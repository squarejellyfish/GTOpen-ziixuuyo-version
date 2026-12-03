//! Study Lab: a narrow, read-only API over exported study snapshots.
//!
//! `tools/studylab/export_snapshot.py` writes precomputed JSON (and
//! byte-identical screenshots) under `<root>/snapshot/`. This module only
//! serves those files, by id, over GET:
//!
//! - `/api/study/sessions` → `snapshot/index.json`
//! - `/api/study/sessions/{sid}` → `snapshot/{sid}/session.json`
//! - `/api/study/sessions/{sid}/hands/{hid}` → `snapshot/{sid}/hands/{hid}.json`
//! - `/api/study/sessions/{sid}/solves/{name}` → `snapshot/{sid}/solves/{name}.json`
//! - `/api/study/sessions/{sid}/screenshots/{hid}` → `snapshot/{sid}/screenshots/{hid}.png`
//!
//! Ids are restricted to `[A-Za-z0-9][A-Za-z0-9_.-]{0,80}` without `..`, so
//! no request can name a path; each resolved file must be a regular file
//! reached without symlinks and must stay inside the canonical snapshot root.
//! `<root>` is `GTOPEN_STUDYLAB_DIR`, else `cache/studylab` (gitignored).
//! Nothing here writes, launches a solver, or touches the solver sessions.

use axum::extract::Path as UrlPath;
use axum::http::{header, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use std::path::{Path, PathBuf};
use std::sync::Arc;

pub fn routes<S: Clone + Send + Sync + 'static>() -> Router<S> {
    let root = std::env::var_os("GTOPEN_STUDYLAB_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from("cache/studylab"));
    routes_at(root)
}

pub fn routes_at<S: Clone + Send + Sync + 'static>(root: PathBuf) -> Router<S> {
    let snap = Arc::new(root.join("snapshot"));
    let s1 = snap.clone();
    let s2 = snap.clone();
    let s3 = snap.clone();
    let s4 = snap.clone();
    let s5 = snap;
    Router::new()
        .route(
            "/api/study/sessions",
            get(move || serve(s1, vec![], "index.json")),
        )
        .route(
            "/api/study/sessions/{sid}",
            get(move |UrlPath(sid): UrlPath<String>| serve(s2, vec![sid], "session.json")),
        )
        .route(
            "/api/study/sessions/{sid}/hands/{hid}",
            get(move |UrlPath((sid, hid)): UrlPath<(String, String)>| {
                serve(s3, vec![sid, "hands".into()], leaf(hid, "json"))
            }),
        )
        .route(
            "/api/study/sessions/{sid}/solves/{name}",
            get(move |UrlPath((sid, name)): UrlPath<(String, String)>| {
                serve(s4, vec![sid, "solves".into()], leaf(name, "json"))
            }),
        )
        .route(
            "/api/study/sessions/{sid}/screenshots/{hid}",
            get(move |UrlPath((sid, hid)): UrlPath<(String, String)>| {
                serve(s5, vec![sid, "screenshots".into()], leaf(hid, "png"))
            }),
        )
}

/// File name for an id, or an empty (always rejected) name for a bad id.
fn leaf(id: String, ext: &str) -> String {
    if safe_id(&id) {
        format!("{id}.{ext}")
    } else {
        String::new()
    }
}

/// Snapshot ids: a short ASCII name, never a path. `.` is allowed inside
/// (exporter session ids), `..` and leading dots are not.
pub fn safe_id(s: &str) -> bool {
    let b = s.as_bytes();
    !b.is_empty()
        && b.len() <= 81
        && b[0].is_ascii_alphanumeric()
        && b.iter()
            .all(|&c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'.' | b'-'))
        && !s.contains("..")
}

fn not_found(msg: &str) -> Response {
    let body = serde_json::json!({ "error": msg }).to_string();
    (
        StatusCode::NOT_FOUND,
        [(header::CONTENT_TYPE, "application/json")],
        body,
    )
        .into_response()
}

/// Resolve `snap/dirs.../name` without following symlinks; `None` when any
/// id is unsafe, a component is a symlink or not a plain dir/file, or the
/// canonical result leaves the canonical snapshot root.
pub fn resolve(snap: &Path, dirs: &[String], name: &str) -> Option<PathBuf> {
    let parts: Vec<&str> = dirs.iter().map(String::as_str).chain([name]).collect();
    if parts.iter().any(|p| !safe_id(p)) {
        return None;
    }
    let root = std::fs::canonicalize(snap).ok()?;
    let mut cur = snap.to_path_buf();
    for (i, p) in parts.iter().enumerate() {
        cur.push(p);
        let md = std::fs::symlink_metadata(&cur).ok()?;
        let last = i + 1 == parts.len();
        if md.file_type().is_symlink() || (last && !md.is_file()) || (!last && !md.is_dir()) {
            return None;
        }
    }
    let real = std::fs::canonicalize(&cur).ok()?;
    real.starts_with(&root).then_some(real)
}

async fn serve(snap: Arc<PathBuf>, dirs: Vec<String>, name: impl Into<String>) -> Response {
    let name = name.into();
    let index = dirs.is_empty() && name == "index.json";
    let found = tokio::task::spawn_blocking(move || {
        resolve(&snap, &dirs, &name).and_then(|p| std::fs::read(&p).ok().map(|b| (p, b)))
    })
    .await
    .ok()
    .flatten();
    match found {
        Some((p, bytes)) => {
            let ctype = if p.extension().is_some_and(|e| e == "png") {
                "image/png"
            } else {
                "application/json"
            };
            ([(header::CONTENT_TYPE, ctype)], bytes).into_response()
        }
        // no snapshot yet: an empty library, not an error, so the UI can say how to export one
        None if index => (
            [(header::CONTENT_TYPE, "application/json")],
            r#"{"sessions":[],"missing":true}"#,
        )
            .into_response(),
        None => not_found("not in the Study Lab snapshot"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::{to_bytes, Body};
    use axum::http::Request;
    use tower::ServiceExt;

    fn fixture(tag: &str) -> PathBuf {
        let root =
            std::env::temp_dir().join(format!("gtopen-studylab-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let s = root.join("snapshot/sess-1");
        std::fs::create_dir_all(s.join("hands")).unwrap();
        std::fs::create_dir_all(s.join("solves")).unwrap();
        std::fs::create_dir_all(s.join("screenshots")).unwrap();
        std::fs::write(
            root.join("snapshot/index.json"),
            r#"{"sessions":[{"id":"sess-1"}]}"#,
        )
        .unwrap();
        std::fs::write(s.join("session.json"), r#"{"id":"sess-1"}"#).unwrap();
        std::fs::write(s.join("hands/123.json"), r#"{"id":"123"}"#).unwrap();
        std::fs::write(s.join("solves/123_flop.json"), r#"{"name":"123_flop"}"#).unwrap();
        std::fs::write(s.join("screenshots/123.png"), b"\x89PNG").unwrap();
        // a secret outside the snapshot root
        std::fs::write(root.join("secret.json"), r#"{"secret":true}"#).unwrap();
        root
    }

    async fn get(root: &Path, uri: &str) -> (StatusCode, String, String) {
        let app: Router = routes_at(root.to_path_buf());
        let res = app
            .oneshot(Request::get(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        let status = res.status();
        let ctype = res
            .headers()
            .get(header::CONTENT_TYPE)
            .map(|v| v.to_str().unwrap().to_string())
            .unwrap_or_default();
        let body = to_bytes(res.into_body(), 1 << 20).await.unwrap();
        (status, ctype, String::from_utf8_lossy(&body).into_owned())
    }

    #[tokio::test]
    async fn serves_snapshot_files_by_id() {
        let root = fixture("ok");
        let (s, _, b) = get(&root, "/api/study/sessions").await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains("sess-1"));
        assert!(get(&root, "/api/study/sessions/sess-1")
            .await
            .2
            .contains("\"id\""));
        assert!(get(&root, "/api/study/sessions/sess-1/hands/123")
            .await
            .2
            .contains("123"));
        assert!(get(&root, "/api/study/sessions/sess-1/solves/123_flop")
            .await
            .2
            .contains("123_flop"));
        let (s, ct, _) = get(&root, "/api/study/sessions/sess-1/screenshots/123").await;
        assert_eq!((s, ct.as_str()), (StatusCode::OK, "image/png"));
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn rejects_traversal_and_unknown_ids() {
        let root = fixture("trav");
        for uri in [
            "/api/study/sessions/..",
            "/api/study/sessions/%2e%2e",
            "/api/study/sessions/sess-1/hands/..%2F..%2Fsecret",
            "/api/study/sessions/sess-1/hands/%2E%2E%2Fsession",
            "/api/study/sessions/sess-1/solves/..%2F..%2F..%2Fsecret",
            "/api/study/sessions/sess-1/hands/.hidden",
            "/api/study/sessions/sess-1/hands/nope",
            "/api/study/sessions/%2Fetc%2Fpasswd",
            "/api/study/sessions/sess-1/screenshots/123.png",
        ] {
            let (s, _, b) = get(&root, uri).await;
            assert_eq!(s, StatusCode::NOT_FOUND, "{uri} must 404");
            assert!(!b.contains("secret"), "{uri} leaked");
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn refuses_symlinks_inside_the_snapshot() {
        let root = fixture("link");
        let s = root.join("snapshot/sess-1");
        std::os::unix::fs::symlink(root.join("secret.json"), s.join("hands/999.json")).unwrap();
        std::os::unix::fs::symlink(root.join("snapshot/sess-1"), root.join("snapshot/alias"))
            .unwrap();
        let (st, _, b) = get(&root, "/api/study/sessions/sess-1/hands/999").await;
        assert_eq!(st, StatusCode::NOT_FOUND);
        assert!(!b.contains("secret"));
        assert_eq!(
            get(&root, "/api/study/sessions/alias").await.0,
            StatusCode::NOT_FOUND
        );
        assert_eq!(
            get(&root, "/api/study/sessions/alias/hands/123").await.0,
            StatusCode::NOT_FOUND
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn only_get_is_routed() {
        let root = fixture("post");
        for uri in [
            "/api/study/sessions",
            "/api/study/sessions/sess-1/hands/123",
        ] {
            for m in ["POST", "PUT", "DELETE"] {
                let app: Router = routes_at(root.clone());
                let res = app
                    .oneshot(
                        Request::builder()
                            .method(m)
                            .uri(uri)
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(res.status(), StatusCode::METHOD_NOT_ALLOWED, "{m} {uri}");
            }
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn missing_snapshot_is_an_empty_library() {
        let root =
            std::env::temp_dir().join(format!("gtopen-studylab-none-{}", std::process::id()));
        let (s, _, b) = get(&root, "/api/study/sessions").await;
        assert_eq!(s, StatusCode::OK);
        assert!(b.contains("\"missing\":true"));
        assert_eq!(
            get(&root, "/api/study/sessions/sess-1").await.0,
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn ids_are_never_paths() {
        for ok in [
            "sess-1",
            "1234567890",
            "1234567890_flop",
            "2030-01-01_0100-0200",
            "a.b",
        ] {
            assert!(safe_id(ok), "{ok}");
        }
        for bad in [
            "", "..", "a..b", ".x", "a/b", "a\\b", "/etc", "a b", "#1", "%2e", "é",
        ] {
            assert!(!safe_id(bad), "{bad}");
        }
    }
}
