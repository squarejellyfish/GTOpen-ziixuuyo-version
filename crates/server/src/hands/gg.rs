//! GGPoker cash-game hand history parser.
//!
//! Money is integer cents throughout; `$0.05` is parsed by hand, never
//! through `f64`. A line the parser does not know inside a hand rejects that
//! hand, so a format change shows up at once instead of silently skewing
//! results. Every parser fix ships with a `PARSER_VERSION` bump (stored
//! hands are parsed again from their `raw` text at server start).

use serde::{Deserialize, Serialize};
use solver::cards::{card_from_str, card_to_string, Card};

use super::allin;

/// 2: Rush & Cash "Cash Drop to Pot" lines. 3: run it twice / three times.
pub const PARSER_VERSION: u32 = 3;

pub const SITE: &str = "GGPoker";

/// `$2.71` → 271. Up to two decimals; `,` thousands separators allowed.
pub fn money(s: &str) -> Result<u64, String> {
    let bad = || format!("bad amount {s:?}");
    let t = s.trim().strip_prefix('$').ok_or_else(bad)?.replace(',', "");
    let (whole, frac) = t.split_once('.').unwrap_or((&t, ""));
    if whole.is_empty()
        || frac.len() > 2
        || !whole.bytes().all(|b| b.is_ascii_digit())
        || !frac.bytes().all(|b| b.is_ascii_digit())
    {
        return Err(bad());
    }
    let w: u64 = whole.parse().map_err(|_| bad())?;
    let f: u64 = if frac.is_empty() {
        0
    } else {
        format!("{frac:0<2}").parse().map_err(|_| bad())?
    };
    Ok(w * 100 + f)
}

/// Seat names, first to act before the flop first. The same table as
/// `positionsFor()` in `web/js/seat_names.js`: keep the two in step.
pub fn positions_for(n: usize) -> Vec<&'static str> {
    match n {
        2 => vec!["SB", "BB"],
        3 => vec!["BTN", "SB", "BB"],
        6 => vec!["UTG", "HJ", "CO", "BTN", "SB", "BB"],
        7 => vec!["UTG", "LJ", "HJ", "CO", "BTN", "SB", "BB"],
        8 => vec!["UTG", "UTG1", "LJ", "HJ", "CO", "BTN", "SB", "BB"],
        9 => vec!["UTG", "UTG1", "MP", "LJ", "HJ", "CO", "BTN", "SB", "BB"],
        _ => {
            let all = ["UTG", "UTG1", "MP", "LJ", "HJ", "CO", "BTN"];
            let k = n.saturating_sub(2).min(7);
            let mut v: Vec<&str> = all[7 - k..].to_vec();
            v.extend(["SB", "BB"]);
            v
        }
    }
}

// ---------------------------------------------------------------------------
// The parsed hand (serialises as the API's HandDetail, minus id/tag/note)
// ---------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug)]
pub struct Player {
    pub seat: u32,
    pub name: String,
    pub position: String,
    pub stack_cents: u64,
    pub is_hero: bool,
    pub cards: Option<Vec<String>>,
    pub in_at_end: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct Post {
    pub seat: u32,
    pub kind: &'static str,
    pub amount_cents: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct Action {
    pub seat: u32,
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub amount_cents: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to_cents: Option<u64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub allin: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct Uncalled {
    pub seat: u32,
    pub amount_cents: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct Street {
    pub street: &'static str,
    pub cards: Vec<String>,
    pub pot_start_cents: u64,
    pub players_start: u32,
    pub actions: Vec<Action>,
    pub uncalled: Vec<Uncalled>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Show {
    pub seat: u32,
    pub cards: Option<Vec<String>>,
    pub collected_cents: u64,
    pub shown: bool,
}

#[derive(Serialize, Clone, Debug)]
pub struct Cashout {
    pub seat: u32,
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub amount_cents: Option<u64>,
}

/// One board of a hand run more than once, and who collected on it.
#[derive(Serialize, Clone, Debug)]
pub struct Run {
    pub board: Vec<String>,
    pub collected: Vec<RunWin>,
}

#[derive(Serialize, Clone, Debug)]
pub struct RunWin {
    pub seat: u32,
    pub collected_cents: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct Fees {
    pub rake_cents: u64,
    pub jackpot_cents: u64,
    pub other_cents: u64,
}

#[derive(Serialize, Clone, Debug)]
pub struct HeroResult {
    pub net_cents: i64,
    pub allin: bool,
    pub allin_ev_cents: i64,
    pub allin_equity: Option<f64>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Detail {
    pub hand_id: String,
    pub played_at: String,
    pub site: &'static str,
    pub game: &'static str,
    pub stakes: String,
    pub sb_cents: u64,
    pub bb_cents: u64,
    pub table: String,
    pub max_seats: u32,
    pub button_seat: u32,
    pub pot_cents: u64,
    pub eff_stack_cents: u64,
    pub players: Vec<Player>,
    pub posts: Vec<Post>,
    /// Money the room adds to the pot before the deal (Rush & Cash "Cash
    /// Drop to Pot"). No seat pays it; the winner of the pot takes it.
    pub cash_drop_cents: u64,
    /// Every board when the hand was run two or three times (the first is
    /// the board the streets show); empty for a hand run once.
    pub runs: Vec<Run>,
    pub streets: Vec<Street>,
    pub showdown: Vec<Show>,
    pub cashout: Vec<Cashout>,
    pub fees: Fees,
    pub hero: HeroResult,
    /// Board as far as the Board column goes (§4 col 7).
    #[serde(skip)]
    pub hero_board: Vec<Card>,
    #[serde(skip)]
    pub hero_cards: [Card; 2],
    #[serde(skip)]
    pub hero_seat: u32,
    #[serde(skip)]
    pub went_to_showdown: bool,
}

/// The stored, sortable columns of one hand (§4).
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Columns {
    pub hand_id: String,
    pub played_at: String,
    pub site: String,
    pub position: String,
    pub hero_cards: String,
    pub board: String,
    pub pot_type: String,
    pub actions: [String; 4],
    pub allin_runout: [bool; 4],
    pub pot_cents: u64,
    pub net_cents: i64,
    pub stakes: String,
    pub rake_cents: u64,
    pub jackpot_cents: u64,
    pub other_fees_cents: u64,
    pub eff_stack_cents: u64,
    pub players: u32,
    pub table: String,
    pub hero_seat: u32,
    pub button_seat: u32,
    pub bb_cents: u64,
    pub allin: bool,
    pub allin_ev_cents: i64,
    pub went_to_showdown: bool,
}

fn cards_str(cs: &[Card]) -> Vec<String> {
    cs.iter().map(|&c| card_to_string(c)).collect()
}

impl Detail {
    pub fn columns(&self) -> Columns {
        let hero = self.players.iter().find(|p| p.is_hero).expect("hero");
        let pre = &self.streets[0];
        let raises = pre.actions.iter().filter(|a| a.kind == "raise").count();
        let pot_type = if self.streets.len() < 2 {
            "Preflop"
        } else {
            ["Limped", "SRP", "3-bet", "4-bet"]
                .get(raises)
                .copied()
                .unwrap_or("5-bet+")
        };
        let mut actions: [String; 4] = Default::default();
        let mut runout = [false; 4];
        for (i, s) in self.streets.iter().enumerate().take(4) {
            actions[i] = s
                .actions
                .iter()
                .map(|a| match a.kind {
                    "fold" => 'F',
                    "check" => 'X',
                    "call" => 'C',
                    "bet" => 'B',
                    _ => 'R',
                })
                .collect();
            runout[i] = s.actions.is_empty();
        }
        Columns {
            hand_id: self.hand_id.clone(),
            played_at: self.played_at.clone(),
            site: SITE.into(),
            position: hero.position.clone(),
            hero_cards: cards_str(&self.hero_cards).join(" "),
            board: cards_str(&self.hero_board).join(" "),
            pot_type: pot_type.into(),
            actions,
            allin_runout: runout,
            pot_cents: self.pot_cents,
            net_cents: self.hero.net_cents,
            stakes: self.stakes.clone(),
            rake_cents: self.fees.rake_cents,
            jackpot_cents: self.fees.jackpot_cents,
            other_fees_cents: self.fees.other_cents,
            eff_stack_cents: self.eff_stack_cents,
            players: self.players.len() as u32,
            table: self.table.clone(),
            hero_seat: self.hero_seat,
            button_seat: self.button_seat,
            bb_cents: self.bb_cents,
            allin: self.hero.allin,
            allin_ev_cents: self.hero.allin_ev_cents,
            went_to_showdown: self.went_to_showdown,
        }
    }
}

// ---------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------

/// One hand's text, its id when the header gave one, for the reject list.
#[derive(Debug)]
pub struct HandText<'a> {
    pub id: String,
    pub text: &'a str,
}

/// Split a file into hands. `Err` is a user-facing file-level rejection.
pub fn split_file(text: &str) -> Result<Vec<HandText<'_>>, String> {
    let text = text.strip_prefix('\u{feff}').unwrap_or(text);
    if text.contains('\u{fffd}') || text.contains('\0') {
        return Err("This file is not plain text.".into());
    }
    let mut starts: Vec<usize> = Vec::new();
    let mut off = 0;
    for line in text.split_inclusive('\n') {
        if line.starts_with("Poker Hand #") {
            starts.push(off);
        }
        off += line.len();
    }
    if starts.is_empty() {
        return Err("Not a GGPoker hand history: no hands found.".into());
    }
    let mut out = Vec::new();
    for (k, &s) in starts.iter().enumerate() {
        let e = starts.get(k + 1).copied().unwrap_or(text.len());
        let t = text[s..e].trim_end();
        let header = t.lines().next().unwrap_or("");
        if header.contains("Tournament") || header.contains(" Buy-in") {
            return Err("Tournaments are not supported, only cash games.".into());
        }
        let id = header
            .strip_prefix("Poker Hand #")
            .and_then(|r| r.split(':').next())
            .unwrap_or("")
            .to_string();
        out.push(HandText { id, text: t });
    }
    Ok(out)
}

// ---------------------------------------------------------------------------
// One hand
// ---------------------------------------------------------------------------

#[derive(Default, Clone)]
struct P {
    seat: u32,
    name: String,
    start: u64,
    stack: u64,
    committed: u64,
    put_in: u64,
    folded: bool,
    cards: Option<[Card; 2]>,
    shown: bool,
    mucked: bool,
    collected: u64,
}

fn bracket_cards(s: &str) -> Result<Vec<Card>, String> {
    let a = s.rfind('[').ok_or("missing cards")?;
    let b = s[a..].find(']').ok_or("missing cards")? + a;
    s[a + 1..b].split_whitespace().map(card_from_str).collect()
}

/// Every `[..]` group of cards on a line, in order.
fn brackets(s: &str) -> Result<Vec<Vec<Card>>, String> {
    let mut out = Vec::new();
    let mut rest = s;
    while let Some(a) = rest.find('[') {
        let b = rest[a..].find(']').ok_or("missing cards")? + a;
        out.push(
            rest[a + 1..b]
                .split_whitespace()
                .map(card_from_str)
                .collect::<Result<Vec<_>, _>>()?,
        );
        rest = &rest[b + 1..];
    }
    Ok(out)
}

fn two(cs: Vec<Card>) -> Result<[Card; 2], String> {
    match cs[..] {
        [a, b] => Ok([a, b]),
        _ => Err("expected two hole cards".into()),
    }
}

const STREETS: [&str; 4] = ["preflop", "flop", "turn", "river"];

pub fn parse_hand(text: &str) -> Result<Detail, String> {
    let mut lines = text.lines().map(str::trim_end).filter(|l| !l.is_empty());
    let unrec = |l: &str| format!("Unrecognised line: `{l}`");

    // Header
    let header = lines.next().ok_or("empty hand")?;
    let rest = header
        .strip_prefix("Poker Hand #")
        .ok_or_else(|| unrec(header))?;
    let (hand_id, rest) = rest.split_once(": ").ok_or_else(|| unrec(header))?;
    let (game, played_at) = rest.rsplit_once(" - ").ok_or_else(|| unrec(header))?;
    let (gname, stakes) = game.split_once(" (").ok_or_else(|| unrec(header))?;
    if gname != "Hold'em No Limit" {
        return Err(format!("Only No Limit Hold'em is supported, not {gname}."));
    }
    let stakes = stakes.strip_suffix(')').ok_or_else(|| unrec(header))?;
    let (sb, bb) = stakes.split_once('/').ok_or_else(|| unrec(header))?;
    let (sb_cents, bb_cents) = (money(sb)?, money(bb)?);
    if bb_cents == 0 {
        return Err("The big blind is zero.".into());
    }

    // Table line
    let tl = lines.next().ok_or("missing table line")?;
    let r = tl.strip_prefix("Table '").ok_or_else(|| unrec(tl))?;
    let (table, r) = r.split_once("' ").ok_or_else(|| unrec(tl))?;
    let (max, r) = r.split_once("-max Seat #").ok_or_else(|| unrec(tl))?;
    let button = r.strip_suffix(" is the button").ok_or_else(|| unrec(tl))?;
    let max_seats: u32 = max.parse().map_err(|_| unrec(tl))?;
    let button_seat: u32 = button.parse().map_err(|_| unrec(tl))?;

    let mut ps: Vec<P> = Vec::new();
    let mut posts: Vec<Post> = Vec::new();
    let mut streets: Vec<Street> = Vec::new();
    let mut board: Vec<Card> = Vec::new();
    let mut cashout: Vec<Cashout> = Vec::new();
    let mut hero_fold_board: Option<usize> = None;
    let mut close_board = 0usize; // board size at the last voluntary action
    let mut total_pot: Option<u64> = None;
    let mut cash_drop = 0u64;
    let mut fees = Fees {
        rake_cents: 0,
        jackpot_cents: 0,
        other_cents: 0,
    };
    let mut summary_board: Option<Vec<Card>> = None;
    // run it twice / three times: the boards of runs 2 and 3, who collected
    // on each run, and what the summary says
    let mut extra: Vec<Vec<Card>> = Vec::new();
    let mut run_wins: Vec<Vec<(u32, u64)>> = vec![Vec::new()];
    let mut cur_run = 0usize;
    let mut runs_said: Option<usize> = None;
    let mut summary_runs: Vec<(usize, Vec<Card>)> = Vec::new();
    #[derive(PartialEq)]
    enum Sec {
        Seats,
        Play,
        Summary,
    }
    let mut sec = Sec::Seats;

    let find = |ps: &[P], name: &str| -> Result<usize, String> {
        ps.iter()
            .position(|p| p.name == name)
            .ok_or_else(|| format!("Unknown player `{name}`."))
    };

    for line in lines {
        if sec == Sec::Summary {
            if let Some(r) = line.strip_prefix("Total pot ") {
                for (i, part) in r.split(" | ").enumerate() {
                    let (k, v) = if i == 0 {
                        ("Total", part)
                    } else {
                        part.split_once(' ').ok_or_else(|| unrec(line))?
                    };
                    let v = money(v)?;
                    match k {
                        "Total" => total_pot = Some(v),
                        "Rake" => fees.rake_cents = v,
                        "Jackpot" => fees.jackpot_cents = v,
                        "Bingo" | "Fortune" | "Tax" => fees.other_cents += v,
                        _ => return Err(unrec(line)),
                    }
                }
            } else if line.starts_with("Board [") {
                summary_board = Some(bracket_cards(line)?);
            } else if let Some(n) = line.strip_prefix("Hand was run ") {
                runs_said = Some(match n {
                    "two times" => 2,
                    "three times" => 3,
                    _ => return Err(unrec(line)),
                });
            } else if let Some((k, _)) = ["FIRST Board [", "SECOND Board [", "THIRD Board ["]
                .iter()
                .enumerate()
                .find(|(_, p)| line.starts_with(**p))
            {
                summary_runs.push((k, bracket_cards(line)?));
            } else if !line.starts_with("Seat ") {
                return Err(unrec(line));
            }
            continue;
        }
        if let Some(r) = line.strip_prefix("*** ") {
            let tag = r.split(" ***").next().unwrap_or("");
            // `*** SECOND RIVER ***`: the run (1-3) and the street
            let (run, tag) = match tag.split_once(' ') {
                Some(("FIRST", t)) => (1, t),
                Some(("SECOND", t)) => (2, t),
                Some(("THIRD", t)) => (3, t),
                _ => (0, tag),
            };
            match tag {
                "FLOP" | "TURN" | "RIVER" if sec == Sec::Play && run >= 2 => {
                    // `[shared board] [new cards]`, or only the new flop
                    let bs = brackets(r)?;
                    let new = bs.last().ok_or_else(|| unrec(line))?;
                    let k = run - 2;
                    while extra.len() <= k {
                        extra.push(Vec::new());
                    }
                    let b = &mut extra[k];
                    if bs.len() == 2 {
                        let pre = &bs[0];
                        if b.is_empty() {
                            if board.get(..pre.len()) != Some(&pre[..]) {
                                return Err(unrec(line));
                            }
                            b.extend(pre);
                        } else if b != pre {
                            return Err(unrec(line));
                        }
                    }
                    b.extend(new);
                    let want = match tag {
                        "FLOP" => 3,
                        "TURN" => 4,
                        _ => 5,
                    };
                    if b.len() != want {
                        return Err(unrec(line));
                    }
                }
                "SHOWDOWN" if sec == Sec::Play => {
                    cur_run = run.saturating_sub(1);
                    while run_wins.len() <= cur_run {
                        run_wins.push(Vec::new());
                    }
                }
                "HOLE CARDS" if sec == Sec::Seats => {
                    sec = Sec::Play;
                    streets.push(Street {
                        street: "preflop",
                        cards: vec![],
                        pot_start_cents: cash_drop + ps.iter().map(|p| p.put_in).sum::<u64>(),
                        players_start: ps.len() as u32,
                        actions: vec![],
                        uncalled: vec![],
                    });
                }
                "FLOP" | "TURN" | "RIVER" if sec == Sec::Play => {
                    let want = match tag {
                        "FLOP" => 1,
                        "TURN" => 2,
                        _ => 3,
                    };
                    if streets.len() != want {
                        return Err(unrec(line));
                    }
                    let new = bracket_cards(r)?;
                    if new.len() != if want == 1 { 3 } else { 1 } {
                        return Err(unrec(line));
                    }
                    board.extend(&new);
                    for p in ps.iter_mut() {
                        p.committed = 0;
                    }
                    streets.push(Street {
                        street: STREETS[want],
                        cards: cards_str(&new),
                        pot_start_cents: cash_drop + ps.iter().map(|p| p.put_in).sum::<u64>(),
                        players_start: ps.iter().filter(|p| !p.folded).count() as u32,
                        actions: vec![],
                        uncalled: vec![],
                    });
                }
                "SHOWDOWN" if sec == Sec::Play => {}
                "SUMMARY" if sec == Sec::Play => sec = Sec::Summary,
                _ => return Err(unrec(line)),
            }
            continue;
        }
        if sec == Sec::Seats {
            // `Cash Drop to Pot : total $0.2` (GG Rush & Cash)
            if let Some(r) = line.strip_prefix("Cash Drop to Pot : total ") {
                cash_drop += money(r)?;
                continue;
            }
            if let Some(r) = line.strip_prefix("Seat ") {
                let (n, r) = r.split_once(": ").ok_or_else(|| unrec(line))?;
                let seat: u32 = n.parse().map_err(|_| unrec(line))?;
                let (name, r) = r.split_once(" (").ok_or_else(|| unrec(line))?;
                let (chips, suffix) = r.split_once(" in chips)").ok_or_else(|| unrec(line))?;
                if suffix.contains("sitting out") {
                    continue;
                }
                let start = money(chips)?;
                ps.push(P {
                    seat,
                    name: name.to_string(),
                    start,
                    stack: start,
                    ..Default::default()
                });
                continue;
            }
        }
        if sec == Sec::Play {
            if let Some(r) = line.strip_prefix("Dealt to ") {
                let (name, cards) = match r.find(" [") {
                    Some(i) => (&r[..i], Some(two(bracket_cards(r)?)?)),
                    None => (r, None),
                };
                let i = find(&ps, name)?;
                if cards.is_some() {
                    ps[i].cards = cards;
                }
                continue;
            }
            if let Some(r) = line.strip_prefix("Uncalled bet (") {
                let (amt, name) = r.split_once(") returned to ").ok_or_else(|| unrec(line))?;
                let (amt, i) = (money(amt)?, find(&ps, name)?);
                let p = &mut ps[i];
                if amt > p.committed {
                    return Err(unrec(line));
                }
                p.committed -= amt;
                p.put_in -= amt;
                p.stack += amt;
                let seat = p.seat;
                streets.last_mut().unwrap().uncalled.push(Uncalled {
                    seat,
                    amount_cents: amt,
                });
                continue;
            }
            if let Some(r) = line.strip_suffix(" from pot") {
                if let Some((name, amt)) = r.split_once(" collected ") {
                    let (amt, i) = (money(amt)?, find(&ps, name)?);
                    ps[i].collected += amt;
                    run_wins[cur_run].push((ps[i].seat, amt));
                    continue;
                }
            }
        }
        // `name: verb …`
        let (name, verb) = line.split_once(": ").ok_or_else(|| unrec(line))?;
        let i = find(&ps, name)?;
        let seat = ps[i].seat;
        let (verb, allin_word) = match verb.strip_suffix(" and is all-in") {
            Some(v) => (v, true),
            None => (verb, false),
        };
        if let Some(r) = verb.strip_prefix("posts ") {
            if sec != Sec::Seats && streets.len() > 1 {
                return Err(unrec(line));
            }
            let (kind, amt) = r.rsplit_once(' ').ok_or_else(|| unrec(line))?;
            let amt = money(amt)?;
            let (kind, live) = match kind {
                "small blind" => ("sb", true),
                "big blind" => ("bb", true),
                "straddle" => ("straddle", true),
                "ante" => ("ante", false),
                "missed blind" => ("missed", false),
                _ => return Err(unrec(line)),
            };
            let p = &mut ps[i];
            if amt > p.stack {
                return Err(unrec(line));
            }
            p.stack -= amt;
            p.put_in += amt;
            if live {
                p.committed += amt;
            }
            posts.push(Post {
                seat,
                kind,
                amount_cents: amt,
            });
            continue;
        }
        if sec != Sec::Play {
            return Err(unrec(line));
        }
        let wager = |ps: &mut Vec<P>, to: u64| -> Result<u64, String> {
            let p = &mut ps[i];
            let delta = to.checked_sub(p.committed).ok_or_else(|| unrec(line))?;
            if delta > p.stack {
                return Err(unrec(line));
            }
            p.stack -= delta;
            p.put_in += delta;
            p.committed = to;
            Ok(delta)
        };
        let mut push = |ps: &Vec<P>, kind: &'static str, amount: Option<u64>| {
            let p = &ps[i];
            let st = streets.last_mut().unwrap();
            st.actions.push(Action {
                seat,
                kind,
                amount_cents: amount,
                to_cents: amount.map(|_| p.committed),
                allin: amount.is_some() && (allin_word || p.stack == 0),
            });
        };
        match verb {
            "folds" => {
                ps[i].folded = true;
                if ps[i].name == "Hero" {
                    hero_fold_board = Some(board.len());
                }
                push(&ps, "fold", None);
                close_board = board.len();
            }
            "checks" => {
                push(&ps, "check", None);
                close_board = board.len();
            }
            "Chooses to EV Cashout" => cashout.push(Cashout {
                seat,
                kind: "chose",
                amount_cents: None,
            }),
            "doesn't show hand" => {}
            _ => {
                if let Some(a) = verb
                    .strip_prefix("calls ")
                    .or_else(|| verb.strip_prefix("bets "))
                {
                    let amt = money(a)?;
                    let to = ps[i].committed + amt;
                    wager(&mut ps, to)?;
                    push(
                        &ps,
                        if verb.starts_with("calls") {
                            "call"
                        } else {
                            "bet"
                        },
                        Some(amt),
                    );
                    close_board = board.len();
                } else if let Some(r) = verb.strip_prefix("raises ") {
                    let (_, to) = r.split_once(" to ").ok_or_else(|| unrec(line))?;
                    let d = wager(&mut ps, money(to)?)?;
                    push(&ps, "raise", Some(d));
                    close_board = board.len();
                } else if verb.starts_with("shows ") {
                    ps[i].cards = Some(two(bracket_cards(verb)?)?);
                    ps[i].shown = true;
                } else if verb.starts_with("mucks") {
                    if verb.contains('[') {
                        ps[i].cards = Some(two(bracket_cards(verb)?)?);
                    }
                    ps[i].mucked = true;
                } else if let Some(r) = verb.strip_prefix("Pays Cashout Risk (") {
                    let amt = money(r.strip_suffix(')').ok_or_else(|| unrec(line))?)?;
                    cashout.push(Cashout {
                        seat,
                        kind: "risk_paid",
                        amount_cents: Some(amt),
                    });
                } else if let Some(r) = verb.strip_prefix("Receives Cashout (") {
                    // assumed format; not seen in a real file yet (spec §6.3)
                    let amt = money(r.strip_suffix(')').ok_or_else(|| unrec(line))?)?;
                    cashout.push(Cashout {
                        seat,
                        kind: "received",
                        amount_cents: Some(amt),
                    });
                } else {
                    return Err(unrec(line));
                }
            }
        }
    }

    // ---- self-checks
    if sec != Sec::Summary {
        return Err("The hand is cut short: no summary.".into());
    }
    let hero = ps
        .iter()
        .position(|p| p.name == "Hero")
        .ok_or("Hero is not dealt in.")?;
    let hero_cards = ps[hero].cards.ok_or("Hero's cards are missing.")?;
    let total_pot = total_pot.ok_or("The summary has no total pot.")?;
    let put: u64 = cash_drop + ps.iter().map(|p| p.put_in).sum::<u64>();
    if put != total_pot {
        return Err(format!(
            "The money put in (${}) does not add up to the total pot (${}).",
            dollars(put),
            dollars(total_pot)
        ));
    }
    let collected: u64 = ps.iter().map(|p| p.collected).sum();
    let paid_out =
        total_pot as i64 - (fees.rake_cents + fees.jackpot_cents + fees.other_cents) as i64;
    if (collected as i64 - paid_out).abs() > 1 {
        return Err(format!(
            "The money collected (${}) does not match the pot after rake (${}).",
            dollars(collected),
            dollars(paid_out.max(0) as u64)
        ));
    }
    if let Some(sb) = &summary_board {
        if *sb != board {
            return Err("The summary board does not match the dealt board.".into());
        }
    }
    if extra.iter().any(|b| b.len() != 5) || runs_said.is_some_and(|n| n != 1 + extra.len()) {
        return Err("A board of the run-it-twice hand is incomplete.".into());
    }
    for (k, cards) in &summary_runs {
        let run_board = if *k == 0 {
            Some(&board)
        } else {
            extra.get(k - 1)
        };
        if !run_board.is_some_and(|b| b.ends_with(cards)) {
            return Err("The summary board does not match the dealt board.".into());
        }
    }
    let runs: Vec<Run> = if extra.is_empty() {
        Vec::new()
    } else {
        std::iter::once(&board)
            .chain(&extra)
            .enumerate()
            .map(|(k, b)| Run {
                board: cards_str(b),
                collected: run_wins
                    .get(k)
                    .into_iter()
                    .flatten()
                    .map(|&(seat, c)| RunWin {
                        seat,
                        collected_cents: c,
                    })
                    .collect(),
            })
            .collect()
    };

    // ---- positions: clockwise from the seat after the big blind
    let n = ps.len();
    if n < 2 {
        return Err("Fewer than two players were dealt in.".into());
    }
    ps.sort_by_key(|p| p.seat);
    let hero = ps.iter().position(|p| p.name == "Hero").unwrap();
    let bb_seat = posts.iter().find(|p| p.kind == "bb").map(|p| p.seat);
    let anchor = match bb_seat.and_then(|s| ps.iter().position(|p| p.seat == s)) {
        Some(a) => a,
        None => {
            let btn = ps.iter().position(|p| p.seat >= button_seat).unwrap_or(0);
            (btn + if n == 2 { 1 } else { 2 }) % n
        }
    };
    let names = positions_for(n);
    let mut position = vec![String::new(); n];
    for (k, name) in names.iter().enumerate() {
        position[(anchor + 1 + k) % n] = name.to_string();
    }

    // ---- result
    let mine = |kind: &str| -> i64 {
        cashout
            .iter()
            .filter(|c| c.seat == ps[hero].seat && c.kind == kind)
            .filter_map(|c| c.amount_cents)
            .sum::<u64>() as i64
    };
    let cash_adj = mine("received") - mine("risk_paid");
    let net_cents = ps[hero].collected as i64 - ps[hero].put_in as i64 + cash_adj;

    // ---- all-in EV (§6)
    let live: Vec<bool> = ps.iter().map(|p| !p.folded).collect();
    let n_live = live.iter().filter(|&&l| l).count();
    let with_chips = ps.iter().filter(|p| !p.folded && p.stack > 0).count();
    let applies = n_live >= 2
        && with_chips <= 1
        && close_board < 5
        && board.len() == 5
        && !ps[hero].folded
        && ps
            .iter()
            .enumerate()
            .all(|(k, p)| k == hero || p.folded || (p.shown && p.cards.is_some()));
    let (allin, allin_ev_cents, allin_equity) = if applies {
        let cards: Vec<Option<[Card; 2]>> = ps.iter().map(|p| p.cards).collect();
        let put_in: Vec<u64> = ps.iter().map(|p| p.put_in).collect();
        let r = allin::hero_ev(
            &put_in,
            &live,
            &cards,
            &board[..close_board],
            hero,
            cash_drop,
            total_pot,
            collected,
        );
        (
            true,
            r.ev_cents - ps[hero].put_in as i64 + cash_adj,
            Some(r.main_equity),
        )
    } else {
        (false, net_cents, None)
    };

    let others_max = ps
        .iter()
        .enumerate()
        .filter(|(k, _)| *k != hero)
        .map(|(_, p)| p.start)
        .max()
        .unwrap_or(0);
    let showdown: Vec<Show> = ps
        .iter()
        .filter(|p| p.shown || p.collected > 0 || p.mucked)
        .map(|p| Show {
            seat: p.seat,
            cards: if p.shown {
                p.cards.map(|c| cards_str(&c))
            } else {
                None
            },
            collected_cents: p.collected,
            shown: p.shown,
        })
        .collect();
    let players: Vec<Player> = ps
        .iter()
        .enumerate()
        .map(|(k, p)| Player {
            seat: p.seat,
            name: p.name.clone(),
            position: position[k].clone(),
            stack_cents: p.start,
            is_hero: k == hero,
            cards: if k == hero || p.shown {
                p.cards.map(|c| cards_str(&c))
            } else {
                None
            },
            in_at_end: !p.folded,
        })
        .collect();
    Ok(Detail {
        hand_id: hand_id.to_string(),
        played_at: played_at.to_string(),
        site: SITE,
        game: "NL Hold'em",
        stakes: stakes.replace('$', ""),
        sb_cents,
        bb_cents,
        table: table.to_string(),
        max_seats,
        button_seat,
        pot_cents: total_pot,
        eff_stack_cents: ps[hero].start.min(others_max),
        hero_board: board[..hero_fold_board.unwrap_or(board.len())].to_vec(),
        hero_cards,
        hero_seat: ps[hero].seat,
        went_to_showdown: !ps[hero].folded && n_live >= 2,
        players,
        posts,
        cash_drop_cents: cash_drop,
        runs,
        streets,
        showdown,
        cashout,
        fees,
        hero: HeroResult {
            net_cents,
            allin,
            allin_ev_cents,
            allin_equity,
        },
    })
}

fn dollars(c: u64) -> String {
    format!("{}.{:02}", c / 100, c % 100)
}
