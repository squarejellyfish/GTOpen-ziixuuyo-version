//! All-in EV: Hero's exact share of each pot over every run-out (spec §6).

use solver::cards::{card_mask, Card};
use solver::evaluator::evaluate7;

/// Main pot first, then side pots: `(amount, eligible players)`. Folded
/// players' money goes to the layers it reached; anything above the top
/// live layer joins the top pot.
pub fn pots(put_in: &[u64], live: &[bool]) -> Vec<(u64, Vec<usize>)> {
    let mut levels: Vec<u64> = (0..put_in.len())
        .filter(|&i| live[i])
        .map(|i| put_in[i])
        .collect();
    levels.sort_unstable();
    levels.dedup();
    let mut out = Vec::new();
    let mut prev = 0;
    for (k, &lv) in levels.iter().enumerate() {
        let top = if k + 1 == levels.len() { u64::MAX } else { lv };
        let amount: u64 = put_in.iter().map(|&p| p.min(top) - p.min(prev)).sum();
        let elig: Vec<usize> = (0..put_in.len())
            .filter(|&i| live[i] && put_in[i] >= lv)
            .collect();
        if amount > 0 {
            out.push((amount, elig));
        }
        prev = lv;
    }
    out
}

pub struct Ev {
    /// Hero's expected money back from the pots, after fees, in cents.
    pub ev_cents: i64,
    /// Hero's equity in the main pot.
    pub main_equity: f64,
}

/// Hero's expected return from the pots, fees taken out in proportion.
/// `cash_drop` is money in the main pot that no seat put in.
/// `board` is the board when betting closed; every live player's cards
/// must be known. The largest case, a heads-up preflop all-in, is C(48,5)
/// ≈ 1.7M run-outs, under the spec's 5M sampling threshold, so this always
/// enumerates exactly.
pub fn hero_ev(
    put_in: &[u64],
    live: &[bool],
    cards: &[Option<[Card; 2]>],
    board: &[Card],
    hero: usize,
    cash_drop: u64,
    total_pot: u64,
    collected: u64,
) -> Ev {
    let mut pots = pots(put_in, live);
    // dead money from no seat (a Cash Drop) goes to the main pot
    if let Some(p) = pots.first_mut() {
        p.0 += cash_drop;
    }
    let live_idx: Vec<usize> = (0..live.len()).filter(|&i| live[i]).collect();
    let mut dead = 0u64;
    for c in cards.iter().flatten().flatten().chain(board) {
        dead |= card_mask(*c);
    }
    let deck: Vec<Card> = (0..52u8).filter(|&c| dead & card_mask(c) == 0).collect();
    let need = 5 - board.len();
    let mut share = vec![0f64; pots.len()];
    let mut runs = 0u64;
    let mut full = [0u8; 5];
    full[..board.len()].copy_from_slice(board);
    let mut score = vec![0u32; live.len()];
    let mut idx: Vec<usize> = (0..need).collect();
    loop {
        for (k, &d) in idx.iter().enumerate() {
            full[board.len() + k] = deck[d];
        }
        for &p in &live_idx {
            let h = cards[p].expect("live player's cards");
            let seven = [h[0], h[1], full[0], full[1], full[2], full[3], full[4]];
            score[p] = evaluate7(&seven);
        }
        for (k, (_, elig)) in pots.iter().enumerate() {
            let best = elig.iter().map(|&p| score[p]).max().unwrap();
            if score[hero] == best && elig.contains(&hero) {
                let ties = elig.iter().filter(|&&p| score[p] == best).count();
                share[k] += 1.0 / ties as f64;
            }
        }
        runs += 1;
        // next combination of `need` indices into `deck`
        let mut k = need;
        loop {
            if k == 0 {
                break;
            }
            k -= 1;
            if idx[k] < deck.len() - need + k {
                idx[k] += 1;
                for j in k + 1..need {
                    idx[j] = idx[j - 1] + 1;
                }
                k = usize::MAX;
                break;
            }
        }
        if k != usize::MAX {
            break;
        }
    }
    let keep = if total_pot == 0 {
        1.0
    } else {
        collected as f64 / total_pot as f64
    };
    let mut ev = 0.0;
    for (k, (amount, _)) in pots.iter().enumerate() {
        ev += share[k] / runs as f64 * *amount as f64 * keep;
    }
    let main_equity = if pots.first().is_some_and(|p| p.1.contains(&hero)) {
        share[0] / runs as f64
    } else {
        0.0
    };
    Ev {
        ev_cents: ev.round() as i64,
        main_equity,
    }
}
