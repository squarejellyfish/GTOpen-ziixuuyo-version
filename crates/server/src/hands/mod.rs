//! Study Lab hand tracker: GGPoker hand histories, their storage and API.
//!
//! Hands live in `saves/hands/hands.json` (private, gitignored with
//! `/saves`). Keys carry the uploader, so two people's copies of the same GG
//! hand stay two hands. Uploaders are labels, not identities: anyone can
//! pick any name and see or delete everyone's hands.

pub mod allin;
pub mod gg;
#[cfg(test)]
mod tests;

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use axum::extract::{DefaultBodyLimit, Path as UrlPath, State};
use axum::http::{header, StatusCode};
use axum::response::IntoResponse;
use axum::routing::{get, post};
use axum::{Json, Router};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::{json, Value};

use crate::{bad_request, lock_unpoisoned, ApiError};
use gg::{Columns, PARSER_VERSION};

pub const COLOURS: [&str; 6] = ["red", "orange", "yellow", "green", "blue", "purple"];
const NOTE_MAX: usize = 2000;
const NAME_MAX: usize = 40;

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Uploader {
    pub id: String,
    pub name: String,
    /// Unix seconds; the page shows it in local time.
    pub created_at: u64,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct StoredHand {
    pub id: String,
    #[serde(flatten)]
    pub cols: Columns,
    pub uploader: String,
    pub filename: String,
    pub source: String,
    pub tag: Option<String>,
    pub note: String,
    pub sessions: Vec<String>,
    pub raw: String,
    pub parser_version: u32,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct SessionRec {
    pub key: String,
    pub filename: String,
    pub uploader: String,
    /// Unix seconds; the page shows it in local time.
    pub uploaded_at: u64,
    pub source: String,
    pub hand_ids: Vec<String>,
    pub rejected: u32,
    pub day_first: String,
    pub day_last: String,
}

#[derive(Serialize, Deserialize, Default, Debug)]
pub struct StoreData {
    pub version: u32,
    /// Uploader ids are never reused: this only goes up.
    #[serde(default)]
    pub next_uploader: u64,
    #[serde(default)]
    pub uploaders: BTreeMap<String, Uploader>,
    #[serde(default)]
    pub hands: BTreeMap<String, StoredHand>,
    #[serde(default)]
    pub sessions: BTreeMap<String, SessionRec>,
}

// ponytail: one JSON file rewritten per change; fine to tens of thousands of
// hands. Move to one file per session or SQLite if writes get slow.
pub struct HandStore {
    dir: PathBuf,
    pub data: StoreData,
}

fn now() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

pub struct ParsedFile {
    pub filename: String,
    pub result: Result<Vec<Result<(gg::Detail, String), (String, String)>>, String>,
}

/// Parse one uploaded file (no store lock needed).
pub fn parse_file(filename: &str, text: &str) -> ParsedFile {
    let result = gg::split_file(text).map(|hands| {
        hands
            .into_iter()
            .map(|h| match gg::parse_hand(h.text) {
                Ok(d) => Ok((d, h.text.to_string())),
                Err(e) => Err((h.id, e)),
            })
            .collect()
    });
    ParsedFile {
        filename: filename.to_string(),
        result,
    }
}

#[derive(Serialize, Debug)]
pub struct FileReport {
    pub filename: String,
    pub imported: u32,
    pub duplicates: u32,
    pub rejected: Vec<Value>,
    pub error: Option<String>,
}

impl HandStore {
    fn file(&self) -> PathBuf {
        self.dir.join("hands.json")
    }

    pub fn load(dir: &Path) -> HandStore {
        let mut st = HandStore {
            dir: dir.to_path_buf(),
            data: StoreData {
                version: 1,
                ..Default::default()
            },
        };
        let path = st.file();
        let Ok(text) = std::fs::read_to_string(&path) else {
            return st;
        };
        match serde_json::from_str::<StoreData>(&text) {
            Ok(d) => st.data = d,
            Err(e) => {
                let aside = dir.join(format!("hands.json.corrupt-{}", now()));
                eprintln!(
                    "!!! Study Lab: {} is unreadable ({e}); moved to {} and starting empty",
                    path.display(),
                    aside.display()
                );
                let _ = std::fs::rename(&path, &aside);
                return st;
            }
        }
        st.reparse_old();
        st
    }

    /// Hands stored by an older parser are parsed again from `raw`.
    fn reparse_old(&mut self) {
        let (mut ok, mut failed) = (0, 0);
        for h in self
            .data
            .hands
            .values_mut()
            .filter(|h| h.parser_version < PARSER_VERSION)
        {
            match gg::parse_hand(&h.raw) {
                Ok(d) => {
                    h.cols = d.columns();
                    h.parser_version = PARSER_VERSION;
                    ok += 1;
                }
                Err(e) => {
                    eprintln!("Study Lab: hand {} failed to re-parse: {e}", h.id);
                    failed += 1;
                }
            }
        }
        if ok + failed > 0 {
            eprintln!("Study Lab: re-parsed {ok} hands, {failed} failed");
            if ok > 0 {
                if let Err(e) = self.save() {
                    eprintln!("Study Lab: could not save re-parsed hands: {e}");
                }
            }
        }
    }

    pub fn save(&self) -> std::io::Result<()> {
        use std::io::Write;
        std::fs::create_dir_all(&self.dir)?;
        let tmp = self.dir.join("hands.json.tmp");
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(&serde_json::to_vec(&self.data).map_err(std::io::Error::other)?)?;
        f.sync_all()?;
        drop(f);
        std::fs::rename(&tmp, self.file())
    }

    fn saved(&self) -> Result<(), ApiError> {
        self.save().map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("could not save hands: {e}"),
            )
        })
    }

    pub fn add_uploader(&mut self, name: &str) -> Result<Uploader, ApiError> {
        let name = name.trim();
        let bad = |m: &str| (StatusCode::UNPROCESSABLE_ENTITY, m.to_string());
        if name.is_empty() {
            return Err(bad("Type a name."));
        }
        if name.chars().count() > NAME_MAX {
            return Err(bad("Names are at most 40 characters."));
        }
        if name.chars().any(char::is_control) {
            return Err(bad("A name cannot hold control characters."));
        }
        let low = name.to_lowercase();
        if self
            .data
            .uploaders
            .values()
            .any(|u| u.name.to_lowercase() == low)
        {
            return Err(bad(&format!("{name} is already in the list.")));
        }
        self.data.next_uploader += 1;
        let u = Uploader {
            id: format!("u{}", self.data.next_uploader),
            name: name.to_string(),
            created_at: now(),
        };
        self.data.uploaders.insert(u.id.clone(), u.clone());
        self.saved()?;
        Ok(u)
    }

    pub fn delete_uploader(&mut self, id: &str) -> Result<(), ApiError> {
        let u = self
            .data
            .uploaders
            .get(id)
            .ok_or((StatusCode::NOT_FOUND, "unknown uploader".to_string()))?;
        if self.data.sessions.values().any(|s| s.uploader == id) {
            return Err((
                StatusCode::CONFLICT,
                format!("{} still has uploaded sessions", u.name),
            ));
        }
        self.data.uploaders.remove(id);
        self.saved()
    }

    /// Merge parsed files (§7.2). The uploader must exist.
    pub fn merge(
        &mut self,
        uploader: &str,
        source: &str,
        files: Vec<ParsedFile>,
    ) -> Result<Vec<FileReport>, ApiError> {
        let mut out = Vec::new();
        let at = now();
        for f in files {
            let mut rep = FileReport {
                filename: f.filename.clone(),
                imported: 0,
                duplicates: 0,
                rejected: vec![],
                error: None,
            };
            let hands = match f.result {
                Ok(h) => h,
                Err(e) => {
                    rep.error = Some(e);
                    out.push(rep);
                    continue;
                }
            };
            let skey = format!("{uploader}/{}", f.filename);
            let mut ids = Vec::new();
            let (mut first, mut last): (Option<String>, Option<String>) = (None, None);
            for h in hands {
                let (d, raw) = match h {
                    Ok(x) => x,
                    Err((hand_id, reason)) => {
                        rep.rejected
                            .push(json!({"hand_id": hand_id, "reason": reason}));
                        continue;
                    }
                };
                let day = d.played_at.get(..10).unwrap_or(&d.played_at).to_string();
                if first.as_ref().is_none_or(|f| day < *f) {
                    first = Some(day.clone());
                }
                if last.as_ref().is_none_or(|l| day > *l) {
                    last = Some(day);
                }
                let key = format!("{uploader}:GG:{}", d.hand_id);
                if let Some(old) = self.data.hands.get_mut(&key) {
                    rep.duplicates += 1;
                    if !old.sessions.contains(&skey) {
                        old.sessions.push(skey.clone());
                    }
                } else {
                    rep.imported += 1;
                    self.data.hands.insert(
                        key.clone(),
                        StoredHand {
                            id: key.clone(),
                            cols: d.columns(),
                            uploader: uploader.to_string(),
                            filename: f.filename.clone(),
                            source: source.to_string(),
                            tag: None,
                            note: String::new(),
                            sessions: vec![skey.clone()],
                            raw,
                            parser_version: PARSER_VERSION,
                        },
                    );
                }
                if !ids.contains(&key) {
                    ids.push(key);
                }
            }
            let rejected = rep.rejected.len() as u32;
            let s = self
                .data
                .sessions
                .entry(skey.clone())
                .or_insert_with(|| SessionRec {
                    key: skey.clone(),
                    filename: f.filename.clone(),
                    uploader: uploader.to_string(),
                    uploaded_at: at,
                    source: source.to_string(),
                    hand_ids: vec![],
                    rejected: 0,
                    day_first: String::new(),
                    day_last: String::new(),
                });
            s.uploaded_at = at;
            s.rejected = rejected;
            for id in ids {
                if !s.hand_ids.contains(&id) {
                    s.hand_ids.push(id);
                }
            }
            if let Some(f) = first {
                if s.day_first.is_empty() || f < s.day_first {
                    s.day_first = f;
                }
            }
            if let Some(l) = last {
                if l > s.day_last {
                    s.day_last = l;
                }
            }
            out.push(rep);
        }
        self.saved()?;
        Ok(out)
    }

    pub fn delete_hands(&mut self, ids: &[String]) -> Result<usize, ApiError> {
        let n = ids
            .iter()
            .filter(|id| self.data.hands.remove(*id).is_some())
            .count();
        for s in self.data.sessions.values_mut() {
            s.hand_ids.retain(|h| !ids.contains(h));
        }
        self.saved()?;
        Ok(n)
    }

    pub fn delete_sessions(&mut self, keys: &[String]) -> Result<(usize, usize), ApiError> {
        let ns = keys
            .iter()
            .filter(|k| self.data.sessions.remove(*k).is_some())
            .count();
        let before = self.data.hands.len();
        self.data.hands.retain(|_, h| {
            h.sessions.retain(|s| !keys.contains(s));
            !h.sessions.is_empty()
        });
        let nh = before - self.data.hands.len();
        let hands = &self.data.hands;
        for s in self.data.sessions.values_mut() {
            s.hand_ids.retain(|h| hands.contains_key(h));
        }
        self.saved()?;
        Ok((ns, nh))
    }

    pub fn note(
        &mut self,
        ids: &[String],
        tag: Option<Option<String>>,
        note: Option<String>,
    ) -> Result<usize, ApiError> {
        let mut n = 0;
        for id in ids {
            if let Some(h) = self.data.hands.get_mut(id) {
                if let Some(t) = &tag {
                    h.tag = t.clone();
                }
                if let Some(t) = &note {
                    h.note = t.clone();
                }
                n += 1;
            }
        }
        self.saved()?;
        Ok(n)
    }
}

// ---------------------------------------------------------------------------
// API
// ---------------------------------------------------------------------------

pub type Store = Arc<Mutex<HandStore>>;

pub fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    routes_at(Path::new("saves/hands"))
}

pub fn routes_at<S: Clone + Send + Sync + 'static>(dir: &Path) -> Router<S> {
    let store: Store = Arc::new(Mutex::new(HandStore::load(dir)));
    Router::new()
        .route("/api/hands", get(list))
        .route("/api/hands/sessions", get(sessions))
        .route("/api/hands/uploaders", get(uploaders).post(add_uploader))
        .route("/api/hands/uploaders/delete", post(delete_uploader))
        .route(
            "/api/hands/upload",
            post(upload).layer(DefaultBodyLimit::max(48 * 1024 * 1024)),
        )
        .route("/api/hands/delete", post(delete_hands))
        .route("/api/hands/note", post(note))
        .route("/api/hands/sessions/delete", post(delete_sessions))
        .route("/api/hands/{id}", get(detail))
        .route("/api/hands/{id}/raw", get(raw))
        .with_state(store)
}

async fn blocking<T: Send + 'static>(
    st: Store,
    f: impl FnOnce(&mut HandStore) -> Result<T, ApiError> + Send + 'static,
) -> Result<T, ApiError> {
    tokio::task::spawn_blocking(move || f(&mut lock_unpoisoned(&st)))
        .await
        .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?
}

#[derive(Serialize)]
struct RowView<'a> {
    id: &'a str,
    #[serde(flatten)]
    cols: &'a Columns,
    uploader: &'a str,
    filename: &'a str,
    source: &'a str,
    tag: &'a Option<String>,
    note: &'a str,
    sessions: &'a [String],
}

async fn list(State(st): State<Store>) -> Result<Json<Value>, ApiError> {
    blocking(st, |s| {
        let rows: Vec<RowView> = s
            .data
            .hands
            .values()
            .map(|h| RowView {
                id: &h.id,
                cols: &h.cols,
                uploader: &h.uploader,
                filename: &h.filename,
                source: &h.source,
                tag: &h.tag,
                note: &h.note,
                sessions: &h.sessions,
            })
            .collect();
        Ok(Json(
            json!({"parser_version": PARSER_VERSION, "hands": rows}),
        ))
    })
    .await
}

async fn sessions(State(st): State<Store>) -> Result<Json<Value>, ApiError> {
    blocking(st, |s| {
        let v: Vec<Value> = s
            .data
            .sessions
            .values()
            .map(|r| {
                json!({"key": r.key, "filename": r.filename, "uploader": r.uploader,
                       "day_first": r.day_first, "day_last": r.day_last,
                       "tracked": r.hand_ids.iter().filter(|h| s.data.hands.contains_key(*h)).count(),
                       "uploaded_at": r.uploaded_at, "source": r.source, "rejected": r.rejected})
            })
            .collect();
        Ok(Json(json!({"sessions": v})))
    })
    .await
}

async fn uploaders(State(st): State<Store>) -> Result<Json<Value>, ApiError> {
    blocking(st, |s| {
        let mut v: Vec<&Uploader> = s.data.uploaders.values().collect();
        v.sort_by_key(|u| u.name.to_lowercase());
        let v: Vec<Value> = v
            .into_iter()
            .map(|u| {
                let n = s
                    .data
                    .sessions
                    .values()
                    .filter(|x| x.uploader == u.id)
                    .count();
                json!({"id": u.id, "name": u.name, "sessions": n})
            })
            .collect();
        Ok(Json(json!({"uploaders": v})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NameReq {
    name: String,
}

async fn add_uploader(
    State(st): State<Store>,
    Json(req): Json<NameReq>,
) -> Result<Json<Value>, ApiError> {
    blocking(st, move |s| {
        let u = s.add_uploader(&req.name)?;
        Ok(Json(json!({"id": u.id, "name": u.name})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IdReq {
    id: String,
}

async fn delete_uploader(
    State(st): State<Store>,
    Json(req): Json<IdReq>,
) -> Result<Json<Value>, ApiError> {
    blocking(st, move |s| {
        s.delete_uploader(&req.id)?;
        Ok(Json(json!({"deleted": true})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UploadFile {
    filename: String,
    text: String,
}

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Source {
    File,
    Folder,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct UploadReq {
    uploader: String,
    source: Source,
    files: Vec<UploadFile>,
}

async fn upload(
    State(st): State<Store>,
    Json(req): Json<UploadReq>,
) -> Result<Json<Value>, ApiError> {
    {
        let s = lock_unpoisoned(&st);
        if !s.data.uploaders.contains_key(&req.uploader) {
            return Err(bad_request("Choose an uploader first"));
        }
    }
    for f in &req.files {
        let n = &f.filename;
        if n.is_empty() || n.len() > 255 || n.contains('/') || n.contains('\\') || n.contains("..")
        {
            return Err(bad_request(format!("bad filename {n:?}")));
        }
    }
    let source = match req.source {
        Source::File => "File Upload",
        Source::Folder => "Folder Upload",
    };
    let uploader = req.uploader;
    let parsed = tokio::task::spawn_blocking(move || {
        req.files
            .iter()
            .map(|f| parse_file(&f.filename, &f.text))
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
    blocking(st, move |s| {
        if !s.data.uploaders.contains_key(&uploader) {
            return Err(bad_request("Choose an uploader first"));
        }
        let files = s.merge(&uploader, source, parsed)?;
        Ok(Json(json!({"files": files})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct IdsReq {
    ids: Vec<String>,
}

async fn delete_hands(
    State(st): State<Store>,
    Json(req): Json<IdsReq>,
) -> Result<Json<Value>, ApiError> {
    blocking(st, move |s| {
        Ok(Json(json!({"deleted": s.delete_hands(&req.ids)?})))
    })
    .await
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct KeysReq {
    keys: Vec<String>,
}

async fn delete_sessions(
    State(st): State<Store>,
    Json(req): Json<KeysReq>,
) -> Result<Json<Value>, ApiError> {
    blocking(st, move |s| {
        let (ns, nh) = s.delete_sessions(&req.keys)?;
        Ok(Json(json!({"deleted_sessions": ns, "deleted_hands": nh})))
    })
    .await
}

/// `Some(x)` for a key that is present (even `null`), `None` when absent.
fn present<'de, D: Deserializer<'de>, T: Deserialize<'de>>(d: D) -> Result<Option<T>, D::Error> {
    T::deserialize(d).map(Some)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NoteReq {
    ids: Vec<String>,
    #[serde(default, deserialize_with = "present")]
    tag: Option<Option<String>>,
    #[serde(default)]
    note: Option<String>,
}

async fn note(State(st): State<Store>, Json(req): Json<NoteReq>) -> Result<Json<Value>, ApiError> {
    let bad = |m: String| (StatusCode::UNPROCESSABLE_ENTITY, m);
    if let Some(Some(t)) = &req.tag {
        if !COLOURS.contains(&t.as_str()) {
            return Err(bad(format!("unknown colour {t:?}")));
        }
    }
    if req
        .note
        .as_ref()
        .is_some_and(|n| n.chars().count() > NOTE_MAX)
    {
        return Err(bad("Notes are at most 2,000 characters.".into()));
    }
    blocking(st, move |s| {
        Ok(Json(
            json!({"updated": s.note(&req.ids, req.tag, req.note)?}),
        ))
    })
    .await
}

fn not_found() -> ApiError {
    (StatusCode::NOT_FOUND, "unknown hand".to_string())
}

async fn detail(
    State(st): State<Store>,
    UrlPath(id): UrlPath<String>,
) -> Result<Json<Value>, ApiError> {
    blocking(st, move |s| {
        let h = s.data.hands.get(&id).ok_or_else(not_found)?;
        let d = gg::parse_hand(&h.raw).map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
        let mut v = serde_json::to_value(&d)
            .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))?;
        let o = v.as_object_mut().unwrap();
        o.insert("id".into(), json!(h.id));
        o.insert("uploader".into(), json!(h.uploader));
        o.insert("tag".into(), json!(h.tag));
        o.insert("note".into(), json!(h.note));
        Ok(Json(v))
    })
    .await
}

async fn raw(
    State(st): State<Store>,
    UrlPath(id): UrlPath<String>,
) -> Result<impl IntoResponse, ApiError> {
    blocking(st, move |s| {
        let h = s.data.hands.get(&id).ok_or_else(not_found)?;
        Ok((
            [(header::CONTENT_TYPE, "text/plain; charset=utf-8")],
            h.raw.clone(),
        ))
    })
    .await
}
