"""Independent all-in equity with the Treys evaluator (MIT, installed in the
session venv). This is showdown equity against a *weighted* opponent range;
it ignores future betting and is not solver EV.

- river: exact over the opponent range;
- turn: exact enumeration of every river card x opponent combo;
- flop: Monte Carlo with a deterministic seed; the sample count and the
  standard error are always returned and must be displayed.
Hero/board collisions are removed from the opponent range before weighting.
"""
import bisect
import hashlib
import math
import random

try:
    from treys import Card, Evaluator
    _E = Evaluator()
    AVAILABLE = True
except Exception:  # pragma: no cover - server reports 503 when missing
    AVAILABLE = False

from .cards import RANKS, SUITS

MC_DEFAULT = 20000
MC_MAX = 40000
_INT = {}


def ci(c):
    v = _INT.get(c)
    if v is None:
        v = _INT[c] = Card.new(c)
    return v


def _legal(opp, dead):
    return {c: w for c, w in opp.items() if w > 0 and c[:2] not in dead and c[2:] not in dead}


def combo_equity(hero, board, opp, *, samples=MC_DEFAULT, seed_key=''):
    if not AVAILABLE:
        raise RuntimeError('treys is not installed in this Python')
    h1, h2 = hero[:2], hero[2:]
    dead = set(board) | {h1, h2}
    opp = _legal(opp, dead)
    mass = sum(opp.values())
    if mass <= 0:
        return {'method': 'none', 'reason': 'opponent range is empty after removing hero/board collisions'}
    hand = [ci(h1), ci(h2)]
    base = {'opp_weight': mass, 'opp_combos': len(opp)}
    if len(board) == 5:
        b = [ci(c) for c in board]
        mine = _E.evaluate(b, hand)
        win = tie = 0.0
        for c, w in opp.items():
            r = _E.evaluate(b, [ci(c[:2]), ci(c[2:])])
            if mine < r:
                win += w
            elif mine == r:
                tie += w
        return {**base, 'method': 'exact_river', 'win': win / mass, 'tie': tie / mass,
                'lose': 1 - (win + tie) / mass, 'equity': (win + tie / 2) / mass}
    if len(board) == 4:
        deck = [r + s for r in RANKS for s in SUITS if r + s not in dead]
        win = tie = total = 0.0
        for river in deck:
            b = [ci(c) for c in board] + [ci(river)]
            mine = _E.evaluate(b, hand)
            for c, w in opp.items():
                if river in (c[:2], c[2:]):
                    continue
                r = _E.evaluate(b, [ci(c[:2]), ci(c[2:])])
                total += w
                if mine < r:
                    win += w
                elif mine == r:
                    tie += w
        return {**base, 'method': 'exact_turn_enumeration', 'runouts': len(deck),
                'win': win / total, 'tie': tie / total, 'lose': 1 - (win + tie) / total,
                'equity': (win + tie / 2) / total}
    # flop: deterministic Monte Carlo
    n = max(500, min(int(samples), MC_MAX))
    seed = int.from_bytes(hashlib.sha256(f'{seed_key}|{hero}|{",".join(board)}'.encode()).digest()[:8], 'big')
    rng = random.Random(seed)
    combos = list(opp.items())
    cum, acc = [], 0.0
    for _, w in combos:
        acc += w
        cum.append(acc)
    deck_all = [r + s for r in RANKS for s in SUITS if r + s not in dead]
    win = tie = 0
    bset = [ci(c) for c in board]
    for _ in range(n):
        c = combos[min(bisect.bisect_left(cum, rng.random() * acc), len(combos) - 1)][0]
        o1, o2 = c[:2], c[2:]
        while True:
            t, r = rng.sample(deck_all, 2)
            if t not in (o1, o2) and r not in (o1, o2):
                break
        b = bset + [ci(t), ci(r)]
        mine = _E.evaluate(b, hand)
        theirs = _E.evaluate(b, [ci(o1), ci(o2)])
        if mine < theirs:
            win += 1
        elif mine == theirs:
            tie += 1
    eq = (win + tie / 2) / n
    return {**base, 'method': 'monte_carlo', 'samples': n, 'seed': seed,
            'win': win / n, 'tie': tie / n, 'lose': 1 - (win + tie) / n, 'equity': eq,
            'std_error': math.sqrt(max(eq * (1 - eq), 1e-12) / n)}


def river_range_equities(mine, opp, board):
    """Exact river equity of every combo in `mine` against weighted `opp`,
    with card removal, in O((n+m) log m). Returns {combo: (equity,
    compatible_opponent_mass)}; aggregate over a range by weighting each
    combo with own_weight x compatible_opponent_mass (joint deal weight)."""
    if not AVAILABLE:
        raise RuntimeError('treys is not installed in this Python')
    assert len(board) == 5
    b = [ci(c) for c in board]
    bset = set(board)
    ranks = {}
    for c in set(mine) | set(opp):
        if c[:2] in bset or c[2:] in bset:
            continue
        ranks[c] = _E.evaluate(b, [ci(c[:2]), ci(c[2:])])
    opp = {c: w for c, w in opp.items() if w > 0 and c in ranks}

    def index(items):
        items = sorted(items, key=lambda x: x[0])
        keys = [k for k, _ in items]
        pre = [0.0]
        for _, w in items:
            pre.append(pre[-1] + w)
        return keys, pre

    def below_eq(idx, r):
        keys, pre = idx
        lo = bisect.bisect_left(keys, r)
        hi = bisect.bisect_right(keys, r)
        # treys: larger number = weaker. Hero beats opp with rank > r.
        weaker = pre[-1] - pre[hi]
        equal = pre[hi] - pre[lo]
        return weaker, equal, pre[-1]

    glob = index([(ranks[c], w) for c, w in opp.items()])
    per_card = {}
    for c, w in opp.items():
        for card in (c[:2], c[2:]):
            per_card.setdefault(card, []).append((ranks[c], w))
    per_card = {k: index(v) for k, v in per_card.items()}
    empty = ([], [0.0])
    out = {}
    for c in mine:
        if c not in ranks:
            continue
        r = ranks[c]
        gw, ge, gt = below_eq(glob, r)
        a, b2 = c[:2], c[2:]
        aw, ae, at = below_eq(per_card.get(a, empty), r)
        bw, be, bt = below_eq(per_card.get(b2, empty), r)
        # the identical combo is counted in both card indexes; add it back once
        same = opp.get(c, 0.0)
        sw = same if same and ranks[c] > r else 0.0
        se = same if same and ranks[c] == r else 0.0
        weaker = gw - aw - bw + sw
        equal = ge - ae - be + se
        total = gt - at - bt + same
        if total <= 1e-12:
            continue
        out[c] = ((weaker + equal / 2) / total, total)
    return out
