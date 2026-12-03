//! Study Lab hand tracker tests. Fixtures are made up in the shape of real
//! GGPoker files (player and hand ids changed): hand histories are private
//! and are never committed.

use super::gg::{money, parse_hand, split_file};
use super::*;
use axum::body::Body;
use axum::http::Request;
use tower::ServiceExt;

const FOLD_PRE: &str =
    "Poker Hand #RC9000000001: Hold'em No Limit ($0.01/$0.02) - 2026/11/30 09:15:00
Table 'RushAndCash1' 6-max Seat #1 is the button
Seat 1: aa000001 ($2 in chips)
Seat 2: aa000002 ($1.5 in chips)
Seat 3: Hero ($2.5 in chips)
Seat 4: aa000004 ($3 in chips)
Seat 5: aa000005 ($2.4 in chips)
Seat 6: aa000006 ($1.8 in chips)
aa000002: posts small blind $0.01
Hero: posts big blind $0.02
*** HOLE CARDS ***
Dealt to aa000001
Dealt to aa000002
Dealt to Hero [Td 3c]
Dealt to aa000004
Dealt to aa000005
Dealt to aa000006
aa000004: folds
aa000005: raises $0.04 to $0.06
aa000006: folds
aa000001: folds
aa000002: calls $0.05
Hero: folds
*** FLOP *** [9c 4h 3d]
aa000002: checks
aa000005: bets $0.08
aa000002: calls $0.08
*** TURN *** [9c 4h 3d] [Jh]
aa000002: checks
aa000005: bets $0.2
aa000002: calls $0.2
*** RIVER *** [9c 4h 3d Jh] [2s]
aa000002: checks
aa000005: checks
aa000002: shows [9h 8d] (a pair of Nines)
aa000005: shows [Ad Qd] (Ace high)
*** SHOWDOWN ***
aa000002 collected $0.67 from pot
*** SUMMARY ***
Total pot $0.7 | Rake $0.03 | Jackpot $0 | Bingo $0 | Fortune $0 | Tax $0
Board [9c 4h 3d Jh 2s]
Seat 1: aa000001 (button) folded before Flop (didn't bet)
Seat 2: aa000002 (small blind) showed [9h 8d] and won ($0.67) with a pair of Nines
Seat 3: Hero (big blind) folded before Flop
Seat 4: aa000004 folded before Flop (didn't bet)
Seat 5: aa000005 showed [Ad Qd] and lost with Ace high
Seat 6: aa000006 folded before Flop (didn't bet)";

/// A 4-bet all-in preflop; Hero calls behind and gets lucky.
const ALLIN: &str = "Poker Hand #RC9000000002: Hold'em No Limit ($0.01/$0.02) - 2026/11/30 08:40:00
Table 'RushAndCash2' 6-max Seat #1 is the button
Seat 1: bb000001 ($2.5 in chips)
Seat 2: Hero ($2.2 in chips)
Seat 3: bb000003 ($3 in chips)
Seat 4: bb000004 ($2.6 in chips)
Seat 5: bb000005 ($2 in chips)
Seat 6: bb000006 ($1.9 in chips)
Hero: posts small blind $0.01
bb000003: posts big blind $0.02
*** HOLE CARDS ***
Dealt to bb000001
Dealt to Hero [Td 9d]
Dealt to bb000003
Dealt to bb000004
Dealt to bb000005
Dealt to bb000006
bb000004: folds
bb000005: folds
bb000006: folds
bb000001: raises $0.04 to $0.06
Hero: raises $0.18 to $0.24
bb000003: raises $2.76 to $3 and is all-in
bb000001: folds
Hero: calls $1.96 and is all-in
Uncalled bet ($0.8) returned to bb000003
bb000003: shows [Ac Qs]
Hero: shows [Td 9d]
*** FLOP *** [9s 4h 2c]
*** TURN *** [9s 4h 2c] [Kd]
*** RIVER *** [9s 4h 2c Kd] [9c]
*** SHOWDOWN ***
Hero collected $4.37 from pot
*** SUMMARY ***
Total pot $4.46 | Rake $0.06 | Jackpot $0.03 | Bingo $0 | Fortune $0 | Tax $0
Board [9s 4h 2c Kd 9c]
Seat 1: bb000001 (button) folded before Flop
Seat 2: Hero (small blind) showed [Td 9d] and won ($4.37) with three of a kind, Nines
Seat 3: bb000003 (big blind) showed [Ac Qs] and lost with a pair of Nines
Seat 4: bb000004 folded before Flop (didn't bet)
Seat 5: bb000005 folded before Flop (didn't bet)
Seat 6: bb000006 folded before Flop (didn't bet)";

const TURN_FOLD: &str =
    "Poker Hand #RC9000000003: Hold'em No Limit ($0.01/$0.02) - 2026/12/01 01:02:03
Table 'RushAndCash3' 6-max Seat #1 is the button
Seat 1: cc000001 ($2 in chips)
Seat 2: cc000002 ($2 in chips)
Seat 3: Hero ($2 in chips)
Seat 4: cc000004 ($2 in chips)
Seat 5: cc000005 ($2 in chips)
Seat 6: cc000006 ($2 in chips)
cc000002: posts small blind $0.01
Hero: posts big blind $0.02
*** HOLE CARDS ***
Dealt to cc000001
Dealt to cc000002
Dealt to Hero [As Qc]
Dealt to cc000004
Dealt to cc000005
Dealt to cc000006
cc000004: folds
cc000005: raises $0.03 to $0.05
cc000006: folds
cc000001: folds
cc000002: folds
Hero: raises $0.13 to $0.18
cc000005: calls $0.13
*** FLOP *** [Ah 7c 2d]
Hero: bets $0.1
cc000005: calls $0.1
*** TURN *** [Ah 7c 2d] [Ks]
Hero: checks
cc000005: bets $0.3
Hero: folds
Uncalled bet ($0.3) returned to cc000005
*** SHOWDOWN ***
cc000005 collected $0.55 from pot
*** SUMMARY ***
Total pot $0.57 | Rake $0.02 | Jackpot $0 | Bingo $0 | Fortune $0 | Tax $0
Board [Ah 7c 2d Ks]
Seat 1: cc000001 (button) folded before Flop (didn't bet)
Seat 2: cc000002 (small blind) folded before Flop
Seat 3: Hero (big blind) folded on the Turn
Seat 4: cc000004 folded before Flop (didn't bet)
Seat 5: cc000005 won ($0.55)
Seat 6: cc000006 folded before Flop (didn't bet)";

const WALK: &str = "Poker Hand #RC9000000004: Hold'em No Limit ($0.01/$0.02) - 2026/12/02 10:00:00
Table 'RushAndCash4' 6-max Seat #1 is the button
Seat 1: dd000001 ($2 in chips)
Seat 2: dd000002 ($2 in chips)
Seat 3: Hero ($2 in chips)
Seat 4: dd000004 ($2 in chips)
Seat 5: dd000005 ($2 in chips)
Seat 6: dd000006 ($2 in chips)
dd000002: posts small blind $0.01
Hero: posts big blind $0.02
*** HOLE CARDS ***
Dealt to dd000001
Dealt to dd000002
Dealt to Hero [7c 2d]
Dealt to dd000004
Dealt to dd000005
Dealt to dd000006
dd000004: folds
dd000005: folds
dd000006: folds
dd000001: folds
dd000002: folds
Uncalled bet ($0.01) returned to Hero
*** SHOWDOWN ***
Hero collected $0.02 from pot
*** SUMMARY ***
Total pot $0.02 | Rake $0 | Jackpot $0 | Bingo $0 | Fortune $0 | Tax $0
Seat 1: dd000001 (button) folded before Flop (didn't bet)
Seat 2: dd000002 (small blind) folded before Flop
Seat 3: Hero (big blind) collected ($0.02)
Seat 4: dd000004 folded before Flop (didn't bet)
Seat 5: dd000005 folded before Flop (didn't bet)
Seat 6: dd000006 folded before Flop (didn't bet)";

/// Four players (seat 3 empty), a limped pot to showdown.
const LIMPED: &str =
    "Poker Hand #RC9000000005: Hold'em No Limit ($0.01/$0.02) - 2026/12/02 11:00:00
Table 'RushAndCash5' 6-max Seat #1 is the button
Seat 1: ee000001 ($2 in chips)
Seat 2: ee000002 ($2 in chips)
Seat 4: Hero ($2 in chips)
Seat 5: ee000005 ($2 in chips)
ee000002: posts small blind $0.01
Hero: posts big blind $0.02
*** HOLE CARDS ***
Dealt to ee000001
Dealt to ee000002
Dealt to Hero [Js Tc]
Dealt to ee000005
ee000005: calls $0.02
ee000001: folds
ee000002: calls $0.01
Hero: checks
*** FLOP *** [2c 3d 9h]
ee000002: checks
Hero: checks
ee000005: checks
*** TURN *** [2c 3d 9h] [Jd]
ee000002: checks
Hero: bets $0.04
ee000005: folds
ee000002: calls $0.04
*** RIVER *** [2c 3d 9h Jd] [Qs]
ee000002: checks
Hero: checks
ee000002: shows [9s 8s] (a pair of Nines)
Hero: shows [Js Tc] (a pair of Jacks)
*** SHOWDOWN ***
Hero collected $0.13 from pot
*** SUMMARY ***
Total pot $0.14 | Rake $0.01 | Jackpot $0 | Bingo $0 | Fortune $0 | Tax $0
Board [2c 3d 9h Jd Qs]
Seat 1: ee000001 (button) folded before Flop (didn't bet)
Seat 2: ee000002 (small blind) showed [9s 8s] and lost with a pair of Nines
Seat 4: Hero (big blind) showed [Js Tc] and won ($0.13) with a pair of Jacks
Seat 5: ee000005 folded on the Turn";

/// Another player takes EV Cashout; short player ids.
const OTHER_CASHOUT: &str =
    "Poker Hand #RC9000000006: Hold'em No Limit ($0.01/$0.02) - 2026/11/30 07:30:00
Table 'RushAndCash6' 6-max Seat #1 is the button
Seat 1: f1a ($0.3 in chips)
Seat 2: Hero ($1.75 in chips)
Seat 3: f3 ($2.6 in chips)
Seat 4: f4c4 ($2 in chips)
Seat 5: f5c5f ($1.2 in chips)
Seat 6: f6c6f6 ($3.1 in chips)
Hero: posts small blind $0.01
f3: posts big blind $0.02
*** HOLE CARDS ***
Dealt to f1a
Dealt to Hero [7s 2h]
Dealt to f3
Dealt to f4c4
Dealt to f5c5f
Dealt to f6c6f6
f4c4: folds
f5c5f: folds
f6c6f6: folds
f1a: raises $0.03 to $0.05
Hero: folds
f3: raises $0.17 to $0.22
f1a: raises $0.08 to $0.3 and is all-in
f3: calls $0.08
f1a: shows [Kd Qc]
f3: shows [Jh Js]
*** FLOP *** [Kh 7c 3s]
f1a: Chooses to EV Cashout
*** TURN *** [Kh 7c 3s] [5d]
*** RIVER *** [Kh 7c 3s 5d] [Ks]
f1a: Pays Cashout Risk ($0.06)
*** SHOWDOWN ***
f1a collected $0.58 from pot
*** SUMMARY ***
Total pot $0.61 | Rake $0.03 | Jackpot $0 | Bingo $0 | Fortune $0 | Tax $0
Board [Kh 7c 3s 5d Ks]
Seat 1: f1a (button) showed [Kd Qc] and won ($0.58) with three of a kind, Kings, Cashout Risk ($0.06)
Seat 2: Hero (small blind) folded before Flop
Seat 3: f3 (big blind) showed [Jh Js] and lost with two pair, Kings and Jacks
Seat 4: f4c4 folded before Flop (didn't bet)
Seat 5: f5c5f folded before Flop (didn't bet)
Seat 6: f6c6f6 folded before Flop (didn't bet)";

/// Hero takes EV Cashout and pays the cashout risk; Hero's last raise is
/// an all-in short of a full raise.
const HERO_CASHOUT: &str = "Poker Hand #RC9000000007: Hold'em No Limit ($0.01/$0.02) - 2026/11/30 07:30:00
Table 'RushAndCash7' 6-max Seat #1 is the button
Seat 1: Hero ($0.3 in chips)
Seat 2: g2 ($1.75 in chips)
Seat 3: g3 ($2.6 in chips)
Seat 4: g4 ($2 in chips)
Seat 5: g5 ($1.2 in chips)
Seat 6: g6 ($3.1 in chips)
g2: posts small blind $0.01
g3: posts big blind $0.02
*** HOLE CARDS ***
Dealt to Hero [Kd Qc]
Dealt to g2
Dealt to g3
Dealt to g4
Dealt to g5
Dealt to g6
g4: folds
g5: folds
g6: folds
Hero: raises $0.03 to $0.05
g2: folds
g3: raises $0.17 to $0.22
Hero: raises $0.08 to $0.3 and is all-in
g3: calls $0.08
Hero: shows [Kd Qc]
g3: shows [Jh Js]
*** FLOP *** [Kh 7c 3s]
Hero: Chooses to EV Cashout
*** TURN *** [Kh 7c 3s] [5d]
*** RIVER *** [Kh 7c 3s 5d] [Ks]
Hero: Pays Cashout Risk ($0.06)
*** SHOWDOWN ***
Hero collected $0.58 from pot
*** SUMMARY ***
Total pot $0.61 | Rake $0.03 | Jackpot $0 | Bingo $0 | Fortune $0 | Tax $0
Board [Kh 7c 3s 5d Ks]
Seat 1: Hero (button) showed [Kd Qc] and won ($0.58) with three of a kind, Kings, Cashout Risk ($0.06)
Seat 2: g2 (small blind) folded before Flop
Seat 3: g3 (big blind) showed [Jh Js] and lost with two pair, Kings and Jacks
Seat 4: g4 folded before Flop (didn't bet)
Seat 5: g5 folded before Flop (didn't bet)
Seat 6: g6 folded before Flop (didn't bet)";

/// GG Rush & Cash "Cash Drop to Pot": room money in the pot before the deal.
const CASH_DROP: &str =
    "Poker Hand #RC9000000008: Hold'em No Limit ($0.01/$0.02) - 2026/11/06 11:05:00
Table 'RushAndCash8' 6-max Seat #1 is the button
Seat 1: hh000001 ($1.4 in chips)
Seat 2: Hero ($2.75 in chips)
Seat 3: hh000003 ($4.1 in chips)
Seat 4: hh000004 ($2 in chips)
Seat 5: hh000005 ($3.3 in chips)
Seat 6: hh00006 ($2.2 in chips)
Cash Drop to Pot : total $0.3 
Hero: posts small blind $0.01
hh000003: posts big blind $0.02
*** HOLE CARDS ***
Dealt to hh000001 
Dealt to Hero [6c 6d]
Dealt to hh000003 
Dealt to hh000004 
Dealt to hh000005 
Dealt to hh00006 
hh000004: folds
hh000005: folds
hh00006: raises $0.03 to $0.05
hh000001: folds
Hero: calls $0.04
hh000003: calls $0.03
*** FLOP *** [Ad 9s 2h]
Hero: checks
hh000003: checks
hh00006: checks
*** TURN *** [Ad 9s 2h] [Tc]
Hero: bets $0.3
hh000003: folds
hh00006: folds
Uncalled bet ($0.3) returned to Hero
*** SHOWDOWN ***
Hero collected $0.43 from pot
*** SUMMARY ***
Total pot $0.45 | Rake $0.02 | Jackpot $0 | Bingo $0 | Fortune $0 | Tax $0
Board [Ad 9s 2h Tc]
Seat 1: hh000001 (button) folded before Flop (didn't bet)
Seat 2: Hero (small blind) won ($0.43)
Seat 3: hh000003 (big blind) folded on the Turn
Seat 4: hh000004 folded before Flop (didn't bet)
Seat 5: hh000005 folded before Flop (didn't bet)
Seat 6: hh00006 folded on the Turn";

#[test]
fn cash_drop() {
    let d = parse_hand(CASH_DROP).unwrap();
    assert_eq!(d.cash_drop_cents, 30);
    assert_eq!(d.streets[0].pot_start_cents, 33);
    assert_eq!(d.streets[1].pot_start_cents, 45);
    let c = d.columns();
    assert_eq!(
        (c.pot_cents, c.net_cents, c.pot_type.as_str()),
        (45, 38, "SRP")
    );
    assert_eq!(serde_json::to_value(&d).unwrap()["cash_drop_cents"], 30);
}

/// Run it twice (the shape GG writes: the streets dealt before the all-in
/// are FIRST streets, the second run repeats the shared board).
const RIT2: &str = "Poker Hand #RC9000000009: Hold'em No Limit ($0.01/$0.02) - 2026/11/06 12:10:00
Table 'RushAndCash9' 6-max Seat #1 is the button
Seat 1: ii000001 ($2.2 in chips)
Seat 2: Hero ($1.9 in chips)
Seat 3: ii000003 ($3.1 in chips)
Seat 4: ii00004 ($2 in chips)
Seat 5: ii000005 ($4.2 in chips)
Seat 6: ii000006 ($2.5 in chips)
Hero: posts small blind $0.01
ii000003: posts big blind $0.02
*** HOLE CARDS ***
Dealt to ii000001 
Dealt to Hero [Qc 4d]
Dealt to ii000003 
Dealt to ii00004 
Dealt to ii000005 
Dealt to ii000006 
ii00004: folds
ii000005: raises $0.04 to $0.06
ii000006: folds
ii000001: calls $0.06
Hero: folds
ii000003: raises $0.2 to $0.26
ii000005: calls $0.2
ii000001: folds
*** FIRST FLOP *** [8h 2h 5c]
ii000003: checks
ii000005: bets $0.25
ii000003: calls $0.25
*** FIRST TURN *** [8h 2h 5c] [Tc]
ii000003: checks
ii000005: bets $0.6
ii000003: raises $1.99 to $2.59 and is all-in
ii000005: calls $1.99
ii000003: shows [Qh Jh] (Queen high)
ii000005: shows [Ks Kd] (a pair of Kings)
*** FIRST RIVER *** [8h 2h 5c Tc] [3d]
*** SECOND RIVER *** [8h 2h 5c Tc] [9h]
*** FIRST SHOWDOWN ***
ii000005 collected $3.09 from pot
*** SECOND SHOWDOWN ***
ii000003 collected $3.09 from pot
*** SUMMARY ***
Total pot $6.27 | Rake $0.06 | Jackpot $0.03 | Bingo $0 | Fortune $0 | Tax $0
Hand was run two times
FIRST Board [8h 2h 5c Tc 3d]
SECOND Board [9h]
Seat 1: ii000001 (button) folded before Flop
Seat 2: Hero (small blind) folded before Flop
Seat 3: ii000003 (big blind) showed [Qh Jh] and lost with Queen high, and won ($3.09) with a flush, Queen high
Seat 4: ii00004 folded before Flop (didn't bet)
Seat 5: ii000005 showed [Ks Kd] and won ($3.09) with a pair of Kings, and lost
Seat 6: ii000006 folded before Flop (didn't bet)";

/// Run three times after a preflop all-in. No real file has shown one yet:
/// written in the run-it-twice shape with a THIRD run.
const RIT3: &str = "Poker Hand #RC9000000010: Hold'em No Limit ($0.01/$0.02) - 2026/11/07 10:00:00
Table 'RushAndCash10' 6-max Seat #1 is the button
Seat 1: jj000001 ($2 in chips)
Seat 2: Hero ($1 in chips)
Seat 3: jj000003 ($1 in chips)
Seat 4: jj000004 ($2 in chips)
Seat 5: jj000005 ($2 in chips)
Seat 6: jj000006 ($2 in chips)
Hero: posts small blind $0.01
jj000003: posts big blind $0.02
*** HOLE CARDS ***
Dealt to jj000001 
Dealt to Hero [Ah Ad]
Dealt to jj000003 
Dealt to jj000004 
Dealt to jj000005 
Dealt to jj000006 
jj000004: folds
jj000005: folds
jj000006: folds
jj000001: folds
Hero: raises $0.98 to $1 and is all-in
jj000003: calls $0.98 and is all-in
Hero: shows [Ah Ad]
jj000003: shows [Kc Ks]
*** FIRST FLOP *** [2c 7d 9h]
*** SECOND FLOP *** [3c 8d Th]
*** THIRD FLOP *** [4c 5d Jh]
*** FIRST TURN *** [2c 7d 9h] [Qs]
*** SECOND TURN *** [3c 8d Th] [Js]
*** THIRD TURN *** [4c 5d Jh] [Kh]
*** FIRST RIVER *** [2c 7d 9h Qs] [6s]
*** SECOND RIVER *** [3c 8d Th Js] [2s]
*** THIRD RIVER *** [4c 5d Jh Kh] [3s]
*** FIRST SHOWDOWN ***
Hero collected $0.65 from pot
*** SECOND SHOWDOWN ***
Hero collected $0.65 from pot
*** THIRD SHOWDOWN ***
jj000003 collected $0.64 from pot
*** SUMMARY ***
Total pot $2 | Rake $0.06 | Jackpot $0 | Bingo $0 | Fortune $0 | Tax $0
Hand was run three times
FIRST Board [2c 7d 9h Qs 6s]
SECOND Board [3c 8d Th Js 2s]
THIRD Board [4c 5d Jh Kh 3s]
Seat 1: jj000001 (button) folded before Flop (didn't bet)
Seat 2: Hero (small blind) showed [Ah Ad] and won ($0.65), and won ($0.65), and lost
Seat 3: jj000003 (big blind) showed [Kc Ks] and lost, and lost, and won ($0.64)
Seat 4: jj000004 folded before Flop (didn't bet)
Seat 5: jj000005 folded before Flop (didn't bet)
Seat 6: jj000006 folded before Flop (didn't bet)";

#[test]
fn run_it_twice() {
    let d = parse_hand(RIT2).unwrap();
    let c = d.columns();
    assert_eq!(c.net_cents, -1);
    assert_eq!(c.pot_type, "3-bet");
    assert_eq!(c.actions[2], "XBRC");
    assert_eq!(c.allin_runout[3], true);
    assert_eq!(d.runs.len(), 2);
    assert_eq!(d.runs[0].board, ["8h", "2h", "5c", "Tc", "3d"]);
    assert_eq!(d.runs[1].board, ["8h", "2h", "5c", "Tc", "9h"]);
    assert_eq!(d.runs[0].collected[0].seat, 5);
    assert_eq!(d.runs[1].collected[0].seat, 3);
    assert_eq!(d.runs[1].collected[0].collected_cents, 309);
    assert_eq!(
        d.showdown.iter().map(|x| x.collected_cents).sum::<u64>(),
        618
    );
    // a run's board that does not match the summary is refused
    let bad = RIT2.replace("SECOND Board [9h]", "SECOND Board [9d]");
    assert!(parse_hand(&bad).unwrap_err().contains("summary board"));
}

#[test]
fn run_it_three_times() {
    let d = parse_hand(RIT3).unwrap();
    let c = d.columns();
    assert_eq!(d.runs.len(), 3);
    assert_eq!(d.runs[2].board, ["4c", "5d", "Jh", "Kh", "3s"]);
    assert_eq!(d.runs[2].collected[0].seat, 3);
    assert_eq!(c.net_cents, 130 - 100);
    assert_eq!(c.board, "2c 7d 9h Qs 6s");
    assert_eq!(
        c.actions,
        ["FFFFRC".to_string(), "".into(), "".into(), "".into()]
    );
    // all-in EV is the same however many times the board is run:
    // AhAd vs KcKs is 81.26% of the pot after fees
    assert!(c.allin);
    let eq = d.hero.allin_equity.unwrap();
    assert!((eq - 0.8126).abs() < 0.001, "{eq}");
    assert!((c.allin_ev_cents - ((eq * 194.0).round() as i64 - 100)).abs() <= 1);
    let short = RIT3.replace("*** THIRD RIVER *** [4c 5d Jh Kh] [3s]\n", "");
    assert!(parse_hand(&short).is_err());
}

fn file(hands: &[&str]) -> String {
    hands.join("\n\n\n") + "\n\n"
}

#[test]
fn money_is_cents() {
    assert_eq!(money("$0.1").unwrap(), 10);
    assert_eq!(money("$2").unwrap(), 200);
    assert_eq!(money("$2.71").unwrap(), 271);
    assert_eq!(money("$1,234.5").unwrap(), 123450);
    assert!(money("2").is_err());
    assert!(money("$1.234").is_err());
}

#[test]
fn positions_match_the_page() {
    assert_eq!(gg::positions_for(6), ["UTG", "HJ", "CO", "BTN", "SB", "BB"]);
    assert_eq!(gg::positions_for(5), ["HJ", "CO", "BTN", "SB", "BB"]);
    assert_eq!(gg::positions_for(4), ["CO", "BTN", "SB", "BB"]);
    assert_eq!(gg::positions_for(2), ["SB", "BB"]);
}

#[test]
fn fold_preflop() {
    let c = parse_hand(FOLD_PRE).unwrap().columns();
    assert_eq!(c.position, "BB");
    assert_eq!(c.actions[0], "FRFFCF");
    assert_eq!(c.actions[1], "XBC");
    assert_eq!(c.actions[3], "XX");
    assert_eq!(c.board, "");
    assert_eq!(c.pot_type, "SRP");
    assert_eq!(c.net_cents, -2);
    assert_eq!(c.pot_cents, 70);
    assert!(!c.allin && !c.went_to_showdown);
    assert_eq!(c.allin_ev_cents, c.net_cents);
}

#[test]
fn worked_example() {
    let d = parse_hand(ALLIN).unwrap();
    let c = d.columns();
    assert_eq!(c.players, 6);
    assert_eq!(c.position, "SB");
    assert_eq!(c.hero_cards, "Td 9d");
    assert_eq!(c.pot_type, "4-bet");
    assert_eq!(
        c.actions,
        ["FFFRRRFC".to_string(), "".into(), "".into(), "".into()]
    );
    assert_eq!(c.allin_runout, [false, true, true, true]);
    assert_eq!(c.board, "9s 4h 2c Kd 9c");
    assert_eq!(c.pot_cents, 446);
    assert_eq!(c.net_cents, 217);
    assert_eq!(c.rake_cents, 6);
    assert_eq!(c.jackpot_cents, 3);
    assert_eq!(c.eff_stack_cents, 220);
    assert_eq!(c.stakes, "0.01/0.02");
    assert_eq!(c.bb_cents, 2);
    assert!(c.allin && c.went_to_showdown);
    // Td9d vs AcQs preflop: Hero is behind; EV well under the actual +217
    let eq = d.hero.allin_equity.unwrap();
    assert!(eq > 0.35 && eq < 0.5, "{eq}");
    let expect = (eq * 437.0).round() as i64 - 220;
    assert!(
        (c.allin_ev_cents - expect).abs() <= 1,
        "{} vs {expect}",
        c.allin_ev_cents
    );
    assert_eq!(d.streets[0].pot_start_cents, 3);
    assert_eq!(d.streets[1].pot_start_cents, 446);
    assert_eq!(d.streets[1].players_start, 2);
    assert_eq!(d.streets[0].uncalled[0].amount_cents, 80);
}

#[test]
fn three_bet_hero_folds_turn() {
    let c = parse_hand(TURN_FOLD).unwrap().columns();
    assert_eq!(c.pot_type, "3-bet");
    assert_eq!(c.board, "Ah 7c 2d Ks");
    assert_eq!(
        c.actions,
        ["FRFFFRC".to_string(), "BC".into(), "XBF".into(), "".into()]
    );
    assert_eq!(c.net_cents, -28);
}

#[test]
fn walk_and_limped() {
    let w = parse_hand(WALK).unwrap().columns();
    assert_eq!((w.pot_type.as_str(), w.net_cents), ("Preflop", 1));
    let l = parse_hand(LIMPED).unwrap().columns();
    assert_eq!(l.players, 4);
    assert_eq!(l.position, "BB");
    assert_eq!(l.pot_type, "Limped");
    assert_eq!(
        l.actions,
        ["CFCX".to_string(), "XXX".into(), "XBFC".into(), "XX".into()]
    );
    assert_eq!(l.net_cents, 7);
    assert!(l.went_to_showdown && !l.allin);
}

#[test]
fn cashouts_and_short_ids() {
    let o = parse_hand(OTHER_CASHOUT).unwrap().columns();
    assert_eq!(o.net_cents, -1);
    assert!(!o.allin);
    let d = parse_hand(HERO_CASHOUT).unwrap();
    let h = d.columns();
    assert_eq!(h.pot_type, "4-bet");
    assert_eq!(h.actions[0], "FFFRFRRC");
    assert_eq!(h.net_cents, 58 - 30 - 6);
    assert!(h.allin);
    let eq = d.hero.allin_equity.unwrap();
    assert!((h.allin_ev_cents - ((eq * 58.0).round() as i64 - 30 - 6)).abs() <= 1);
}

#[test]
fn self_checks_reject() {
    let e = parse_hand(&FOLD_PRE.replace("Total pot $0.7 ", "Total pot $0.8 ")).unwrap_err();
    assert!(e.contains("does not add up"), "{e}");
    let e = parse_hand(&FOLD_PRE.replace("aa000006: folds", "aa000006: dances")).unwrap_err();
    assert!(e.starts_with("Unrecognised line"), "{e}");
    let e = parse_hand(&FOLD_PRE.replace("Board [9c 4h 3d Jh 2s]", "Board [9c 4h 3d Jh 5s]"))
        .unwrap_err();
    assert!(e.contains("board"), "{e}");
    let e = parse_hand(&FOLD_PRE.replace("Dealt to Hero [Td 3c]", "Dealt to Hero")).unwrap_err();
    assert!(e.contains("Hero"), "{e}");
    let tour = FOLD_PRE.replace("Hold'em No Limit (", "Tournament #1, Hold'em No Limit (");
    assert!(split_file(&tour).unwrap_err().contains("Tournaments"));
    assert!(split_file("hello").unwrap_err().contains("no hands found"));
    assert_eq!(split_file(&file(&[FOLD_PRE, ALLIN])).unwrap().len(), 2);
}

#[test]
fn allin_equity_known_values() {
    use solver::cards::parse_cards;
    let c = |s: &str| {
        let v = parse_cards(s).unwrap();
        Some([v[0], v[1]])
    };
    // AA vs KK in the same suits: 82.64%, the textbook value (81.26% with
    // no shared suit)
    let r = allin::hero_ev(
        &[100, 100],
        &[true, true],
        &[c("AsAh"), c("KsKh")],
        &[],
        0,
        0,
        200,
        200,
    );
    assert!((r.main_equity - 0.8264).abs() < 0.001, "{}", r.main_equity);
    // a river all-in gives the actual result back exactly
    let board = parse_cards("2c7d9hJsQc").unwrap();
    let r = allin::hero_ev(
        &[100, 100],
        &[true, true],
        &[c("QsQd"), c("AhKh")],
        &board,
        0,
        0,
        200,
        190,
    );
    assert_eq!(r.ev_cents, 190);
    // three-way with a side pot, fixed board: the short stack has the
    // best hand (wins the main 150), Hero second best wins the side 100
    let board = parse_cards("2c7d9hJs3c").unwrap();
    let cards = [c("AsAd"), c("KsKd"), c("QsQd")];
    let put = [50, 100, 100];
    assert_eq!(
        allin::pots(&put, &[true; 3]),
        vec![(150, vec![0, 1, 2]), (100, vec![1, 2])]
    );
    assert_eq!(
        allin::hero_ev(&put, &[true; 3], &cards, &board, 1, 0, 250, 250).ev_cents,
        100
    );
    assert_eq!(
        allin::hero_ev(&put, &[true; 3], &cards, &board, 0, 0, 250, 250).ev_cents,
        150
    );
    assert_eq!(
        allin::hero_ev(&put, &[true; 3], &cards, &board, 2, 0, 250, 250).ev_cents,
        0
    );
    // a Cash Drop of 40 joins the main pot
    assert_eq!(
        allin::hero_ev(&put, &[true; 3], &cards, &board, 0, 40, 290, 290).ev_cents,
        190
    );
    assert_eq!(
        allin::hero_ev(&put, &[true; 3], &cards, &board, 1, 40, 290, 290).ev_cents,
        100
    );
}

/// Manual check against a real file: `GTOPEN_HANDS_SAMPLE=<path> cargo test
/// --release -p server hands::tests::reference_file -- --ignored --nocapture`.
#[test]
#[ignore]
fn reference_file() {
    let path = std::env::var("GTOPEN_HANDS_SAMPLE").expect("GTOPEN_HANDS_SAMPLE");
    let text = std::fs::read_to_string(path).unwrap();
    let hands = split_file(&text).unwrap();
    let mut bad = 0;
    for h in &hands {
        if let Err(e) = parse_hand(h.text) {
            println!("{}: {e}", h.id);
            bad += 1;
        }
    }
    println!("{} hands, {bad} rejected", hands.len());
    assert_eq!(bad, 0);
}

fn tmp(name: &str) -> PathBuf {
    let d = std::env::temp_dir().join(format!("gtopen-hands-{name}-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&d);
    d
}

fn up(s: &mut HandStore, who: &str, name: &str, text: &str) -> FileReport {
    s.merge(who, "File Upload", vec![parse_file(name, text)])
        .unwrap()
        .pop()
        .unwrap()
}

#[test]
fn store_flow() {
    let dir = tmp("flow");
    let mut s = HandStore::load(&dir);
    let alice = s.add_uploader(" Alice ").unwrap();
    assert_eq!((alice.id.as_str(), alice.name.as_str()), ("u1", "Alice"));
    assert_eq!(
        s.add_uploader("alice").unwrap_err().0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        s.add_uploader("").unwrap_err().0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    assert_eq!(
        s.add_uploader(&"x".repeat(41)).unwrap_err().0,
        StatusCode::UNPROCESSABLE_ENTITY
    );
    let bob = s.add_uploader("Bob").unwrap();

    let text = file(&[
        FOLD_PRE,
        ALLIN,
        &FOLD_PRE
            .replace("RC9000000001", "RC9000000099")
            .replace("Total pot $0.7 ", "Total pot $0.8 "),
    ]);
    let r = up(&mut s, "u1", "a.txt", &text);
    assert_eq!((r.imported, r.duplicates, r.rejected.len()), (2, 0, 1));
    assert_eq!(r.rejected[0]["hand_id"], "RC9000000099");
    let r = up(&mut s, "u1", "a.txt", &text);
    assert_eq!((r.imported, r.duplicates), (0, 2));
    assert_eq!(s.data.sessions.len(), 1);
    let sess = &s.data.sessions["u1/a.txt"];
    assert_eq!(
        (
            sess.day_first.as_str(),
            sess.day_last.as_str(),
            sess.rejected
        ),
        ("2026/11/30", "2026/11/30", 1)
    );
    // a second file holding one of the same hands: a duplicate, linked to both
    let r = up(&mut s, "u1", "b.txt", &file(&[ALLIN, WALK]));
    assert_eq!((r.imported, r.duplicates), (1, 1));
    assert_eq!(s.data.hands["u1:GG:RC9000000002"].sessions.len(), 2);
    assert_eq!(s.data.hands["u1:GG:RC9000000002"].filename, "a.txt");
    // the same file from another uploader: separate hands and session
    let r = up(&mut s, &bob.id, "a.txt", &text);
    assert_eq!(r.imported, 2);
    assert_eq!(s.data.hands.len(), 5);

    let ids = vec!["u1:GG:RC9000000001".to_string()];
    s.note(&ids, Some(Some("red".into())), Some("hi".into()))
        .unwrap();
    s.note(&ids, None, Some("changed".into())).unwrap();
    let h = &s.data.hands["u1:GG:RC9000000001"];
    assert_eq!(
        (h.tag.as_deref(), h.note.as_str()),
        (Some("red"), "changed")
    );
    s.note(&ids, Some(None), None).unwrap();
    assert_eq!(s.data.hands["u1:GG:RC9000000001"].tag, None);

    // reload from disk keeps it all; no temp file left behind
    let s2 = HandStore::load(&dir);
    assert_eq!(s2.data.hands.len(), 5);
    assert!(!dir.join("hands.json.tmp").exists());

    assert_eq!(s.delete_hands(&ids).unwrap(), 1);
    assert_eq!(s.data.sessions["u1/a.txt"].hand_ids.len(), 1);
    // deleting a.txt keeps RC…02 (still in b.txt) and leaves Bob alone
    let (ns, nh) = s.delete_sessions(&["u1/a.txt".to_string()]).unwrap();
    assert_eq!((ns, nh), (1, 0));
    assert_eq!(
        s.data.hands["u1:GG:RC9000000002"].sessions,
        vec!["u1/b.txt".to_string()]
    );
    let (ns, nh) = s.delete_sessions(&["u1/b.txt".to_string()]).unwrap();
    assert_eq!((ns, nh), (1, 2));
    assert_eq!(s.data.hands.len(), 2);
    assert!(s.data.hands.keys().all(|k| k.starts_with("u2:")));

    assert_eq!(s.delete_uploader("u2").unwrap_err().0, StatusCode::CONFLICT);
    assert_eq!(
        s.delete_uploader("u9").unwrap_err().0,
        StatusCode::NOT_FOUND
    );
    s.delete_uploader("u1").unwrap();
    assert_eq!(s.add_uploader("Carol").unwrap().id, "u3");
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn corrupt_file_is_moved_aside() {
    let dir = tmp("corrupt");
    std::fs::create_dir_all(&dir).unwrap();
    std::fs::write(dir.join("hands.json"), "{not json").unwrap();
    let s = HandStore::load(&dir);
    assert!(s.data.hands.is_empty());
    let moved = std::fs::read_dir(&dir)
        .unwrap()
        .filter_map(|e| e.ok())
        .any(|e| {
            e.file_name()
                .to_string_lossy()
                .starts_with("hands.json.corrupt-")
        });
    assert!(moved);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn old_parser_version_is_reparsed() {
    let dir = tmp("reparse");
    let mut s = HandStore::load(&dir);
    s.add_uploader("Alice").unwrap();
    up(&mut s, "u1", "a.txt", ALLIN);
    let h = s.data.hands.get_mut("u1:GG:RC9000000002").unwrap();
    h.parser_version = 0;
    h.cols.net_cents = 999;
    h.tag = Some("blue".into());
    h.note = "keep".into();
    s.save().unwrap();
    let s = HandStore::load(&dir);
    let h = &s.data.hands["u1:GG:RC9000000002"];
    assert_eq!((h.parser_version, h.cols.net_cents), (PARSER_VERSION, 217));
    assert_eq!((h.tag.as_deref(), h.note.as_str()), (Some("blue"), "keep"));
    let _ = std::fs::remove_dir_all(&dir);
}

async fn call(app: &Router, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json");
    let req = if method == "GET" {
        req.body(Body::empty())
    } else {
        req.body(Body::from(body.to_string()))
    }
    .unwrap();
    let res = app.clone().oneshot(req).await.unwrap();
    let status = res.status();
    let bytes = axum::body::to_bytes(res.into_body(), usize::MAX)
        .await
        .unwrap();
    (
        status,
        serde_json::from_slice(&bytes)
            .unwrap_or(Value::String(String::from_utf8_lossy(&bytes).into())),
    )
}

#[tokio::test]
async fn api() {
    let dir = tmp("api");
    let app: Router = routes_at(&dir);
    let file = |name: &str, text: &str| json!({"filename": name, "text": text});

    let (s, _) = call(
        &app,
        "POST",
        "/api/hands/upload",
        json!({"source": "file", "files": [file("a.txt", ALLIN)]}),
    )
    .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = call(
        &app,
        "POST",
        "/api/hands/upload",
        json!({"uploader": "u1", "source": "file", "files": [file("a.txt", ALLIN)]}),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (_, v) = call(&app, "GET", "/api/hands", json!(null)).await;
    assert_eq!(v["hands"].as_array().unwrap().len(), 0);

    let (s, v) = call(
        &app,
        "POST",
        "/api/hands/uploaders",
        json!({"name": "Alice"}),
    )
    .await;
    assert_eq!((s, v["id"].as_str()), (StatusCode::OK, Some("u1")));
    let (s, _) = call(
        &app,
        "POST",
        "/api/hands/uploaders",
        json!({"name": "Alice", "x": 1}),
    )
    .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = call(
        &app,
        "POST",
        "/api/hands/upload",
        json!({"uploader": "u1", "source": "file", "files": [file("../a.txt", ALLIN)]}),
    )
    .await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, v) = call(&app, "POST", "/api/hands/upload", json!({"uploader": "u1", "source": "folder", "files": [file("a.txt", ALLIN), file("t.txt", "nothing")]})).await;
    assert_eq!(s, StatusCode::OK, "{v}");
    assert_eq!(v["files"][0]["imported"], 1);
    assert!(v["files"][1]["error"]
        .as_str()
        .unwrap()
        .contains("no hands found"));

    let (_, v) = call(&app, "GET", "/api/hands", json!(null)).await;
    let row = &v["hands"][0];
    assert_eq!(row["id"], "u1:GG:RC9000000002");
    assert_eq!(row["source"], "Folder Upload");
    assert_eq!(row["uploader"], "u1");
    assert!(row.get("raw").is_none());
    let (_, v) = call(&app, "GET", "/api/hands/sessions", json!(null)).await;
    assert_eq!(v["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(v["sessions"][0]["tracked"], 1);
    let (_, v) = call(&app, "GET", "/api/hands/uploaders", json!(null)).await;
    assert_eq!(v["uploaders"][0]["sessions"], 1);

    let (s, d) = call(&app, "GET", "/api/hands/u1:GG:RC9000000002", json!(null)).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(d["id"], "u1:GG:RC9000000002");
    assert_eq!(d["played_at"], "2026/11/30 08:40:00");
    assert_eq!(d["game"], "NL Hold'em");
    assert_eq!(d["bb_cents"], 2);
    assert_eq!(d["button_seat"], 1);
    assert_eq!(d["players"][1]["name"], "Hero");
    assert_eq!(d["players"][1]["position"], "SB");
    assert_eq!(d["players"][1]["cards"], json!(["Td", "9d"]));
    assert_eq!(d["players"][2]["cards"], json!(["Ac", "Qs"]));
    assert_eq!(d["players"][0]["cards"], Value::Null);
    assert_eq!(d["players"][0]["in_at_end"], false);
    assert_eq!(
        d["posts"][0],
        json!({"seat": 2, "kind": "sb", "amount_cents": 1})
    );
    assert_eq!(
        d["streets"][0]["actions"][3],
        json!({"seat": 1, "kind": "raise", "amount_cents": 6, "to_cents": 6})
    );
    assert_eq!(
        d["streets"][0]["actions"][5],
        json!({"seat": 3, "kind": "raise", "amount_cents": 298, "to_cents": 300, "allin": true})
    );
    assert_eq!(
        d["streets"][0]["actions"][0],
        json!({"seat": 4, "kind": "fold"})
    );
    assert_eq!(d["streets"][1]["cards"], json!(["9s", "4h", "2c"]));
    assert_eq!(d["streets"].as_array().unwrap().len(), 4);
    assert_eq!(d["showdown"].as_array().unwrap().len(), 2);
    assert_eq!(
        d["fees"],
        json!({"rake_cents": 6, "jackpot_cents": 3, "other_cents": 0})
    );
    assert_eq!(d["hero"]["net_cents"], 217);
    assert_eq!(d["hero"]["allin"], true);
    assert_eq!(d["tag"], Value::Null);
    let (s, _) = call(&app, "GET", "/api/hands/u1:GG:RC1", json!(null)).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, raw) = call(
        &app,
        "GET",
        "/api/hands/u1:GG:RC9000000002/raw",
        json!(null),
    )
    .await;
    assert_eq!(s, StatusCode::OK);
    assert!(raw
        .as_str()
        .unwrap()
        .starts_with("Poker Hand #RC9000000002"));

    let ids = json!(["u1:GG:RC9000000002"]);
    let (s, _) = call(
        &app,
        "POST",
        "/api/hands/note",
        json!({"ids": ids, "tag": "pink"}),
    )
    .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = call(
        &app,
        "POST",
        "/api/hands/note",
        json!({"ids": ids, "note": "x".repeat(2001)}),
    )
    .await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, v) = call(
        &app,
        "POST",
        "/api/hands/note",
        json!({"ids": ids, "tag": "green", "note": "n"}),
    )
    .await;
    assert_eq!((s, v["updated"].as_u64()), (StatusCode::OK, Some(1)));
    let (_, v) = call(
        &app,
        "POST",
        "/api/hands/uploaders/delete",
        json!({"id": "u1"}),
    )
    .await;
    assert!(v.as_str().unwrap().contains("still has uploaded sessions"));
    let (_, v) = call(
        &app,
        "POST",
        "/api/hands/sessions/delete",
        json!({"keys": ["u1/a.txt"]}),
    )
    .await;
    assert_eq!(v, json!({"deleted_sessions": 1, "deleted_hands": 1}));
    let (_, v) = call(&app, "POST", "/api/hands/delete", json!({"ids": ids})).await;
    assert_eq!(v, json!({"deleted": 0}));
    let _ = std::fs::remove_dir_all(&dir);
}
