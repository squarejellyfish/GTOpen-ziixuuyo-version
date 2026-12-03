"""Heuristic hand categories for study charts.

These labels are *descriptive card facts* (what the two hole cards make with
the board, and simple draw counts). They are not solver output and do not say
whether a hand "is a bluff". The UI shows the solver's action frequencies
inside each category separately.
"""
from collections import Counter

from .cards import RANK_VALUE

MADE = [
    ('straight_plus', 'Straight or better', 'Hole cards make a straight, flush, full house or better that beats the board alone.'),
    ('set_trips', 'Set / trips', 'Pocket pair matching a board card (set) or one hole card matching a board pair (trips).'),
    ('two_pair', 'Two pair', 'Each hole card pairs a different board rank. (One pair on a paired board is counted by its own pair class.)'),
    ('overpair', 'Overpair', 'Pocket pair above every board card.'),
    ('top_pair', 'Top pair', 'One hole card pairs the highest board rank.'),
    ('middle_pair', 'Second pair / pocket pair below top', 'Pairs the second-highest board rank, or a pocket pair between board cards.'),
    ('weak_pair', 'Weak pair', 'Pairs a lower board rank, or a pocket pair below every board card.'),
    ('board_only', 'Plays the board', 'River: the best five cards are the board itself; hole cards add nothing (chops with every other board-player).'),
    ('ace_high', 'Ace/king high', 'No pair from the hole cards; best hole card is an A or K.'),
    ('no_pair', 'Lower no-pair', 'No pair from the hole cards and no A/K.'),
]
DRAWS = [
    ('combo_draw', 'Flush draw + straight draw'),
    ('flush_draw', 'Flush draw (4 to a flush with a hole card)'),
    ('oesd', 'Open-ender / double gutshot (2 straight ranks)'),
    ('gutshot', 'Gutshot (1 straight rank)'),
    ('none', 'No draw counted'),
]
STUDY_GROUPS = [
    ('value_region', 'Strong made hands', 'Straight+, sets/trips, two pair, overpairs. Typical value-betting material, but sizing and board texture still matter.'),
    ('showdown_region', 'Medium showdown value', 'Top/second/weak pairs. Often check, call or thin-value candidates.'),
    ('draw_region', 'Draws without a strong made hand', 'Weak pair or no pair with a flush or straight draw. Semi-bluff candidates (heuristic).'),
    ('board_region', 'Plays the board', 'No improvement over the board on the river. Not air: it ties anything else that plays the board.'),
    ('air_region', 'No pair, no counted draw', 'Bluff candidates if the solver bets them (heuristic; blockers are not counted).'),
]


def _straight_ranks(values):
    """Set of rank values (0..12) that would complete a 5-card straight."""
    vals = set(values)
    if 12 in vals:
        vals.add(-1)
    outs = set()
    for low in range(-1, 9):
        window = set(range(low, low + 5))
        missing = window - vals
        if len(missing) == 1:
            m = missing.pop()
            outs.add(12 if m == -1 else m)
    return outs


def _has_straight(values):
    vals = set(values)
    if 12 in vals:
        vals.add(-1)
    return any(set(range(low, low + 5)) <= vals for low in range(-1, 9))


def classify(combo, board, evaluate=None):
    """Return (made_key, draw_key). `evaluate` is an optional Treys-based
    callable(board, hole) -> (rank class 1=SF..9=high card, full rank)."""
    h = [combo[:2], combo[2:]]
    hr = [RANK_VALUE[c[0]] for c in h]
    br = [RANK_VALUE[c[0]] for c in board]
    bcount = Counter(br)
    distinct = sorted(set(br), reverse=True)
    made = None
    if evaluate is not None:
        cls, rank = evaluate(board, h)
        if len(board) == 5:
            board_cls, board_rank = evaluate(board, None)
            if rank == board_rank:
                made = 'board_only'
            elif cls <= 5:          # straight or better that beats the board alone
                made = 'straight_plus'
        elif cls <= 5:              # < 5 board cards: a 5-card hand must use a hole card
            made = 'straight_plus'
    if made is None:
        pocket = hr[0] == hr[1]
        if pocket and bcount.get(hr[0], 0) >= 1:
            made = 'set_trips'
        elif not pocket and any(bcount.get(r, 0) >= 2 for r in hr):
            made = 'set_trips'
        else:
            paired = [r for r in hr if bcount.get(r, 0) == 1]
            if not pocket and len(paired) == 2:
                made = 'two_pair'
            elif pocket:
                if hr[0] > distinct[0]:
                    made = 'overpair'
                elif hr[0] < distinct[-1]:
                    made = 'weak_pair'
                else:
                    made = 'middle_pair'
            elif paired:
                r = max(paired)
                if r == distinct[0]:
                    made = 'top_pair'
                elif len(distinct) > 1 and r == distinct[1]:
                    made = 'middle_pair'
                else:
                    made = 'weak_pair'
            else:
                made = 'ace_high' if max(hr) >= RANK_VALUE['K'] else 'no_pair'
    draw = 'none'
    if len(board) < 5 and made not in ('straight_plus',):
        suits = Counter(c[1] for c in board + h)
        fd = any(n == 4 and any(c[1] == s for c in h) for s, n in suits.items())
        allv = br + hr
        sd = 0
        if not _has_straight(allv):
            outs = _straight_ranks(allv)
            # count only outs where a hole card participates
            board_only = _straight_ranks(br) if len(set(br)) >= 4 else set()
            outs = {o for o in outs if o not in board_only}
            sd = min(len(outs), 2)
        if fd and sd:
            draw = 'combo_draw'
        elif fd:
            draw = 'flush_draw'
        elif sd == 2:
            draw = 'oesd'
        elif sd == 1:
            draw = 'gutshot'
    return made, draw


def study_group(made, draw):
    if made == 'board_only':
        return 'board_region'
    if made in ('straight_plus', 'set_trips', 'two_pair', 'overpair'):
        return 'value_region'
    if draw != 'none' and made in ('weak_pair', 'ace_high', 'no_pair'):
        return 'draw_region'
    if made in ('top_pair', 'middle_pair', 'weak_pair'):
        return 'showdown_region'
    return 'air_region'


def treys_class_fn():
    try:
        from treys import Card, Evaluator
    except Exception:
        return None
    E = Evaluator()
    cache = {}

    def fn(board, hole):
        """-> (rank class 1..9, full Treys rank; lower is stronger)."""
        key = (tuple(board), tuple(hole) if hole else None)
        if key in cache:
            return cache[key]
        b = [Card.new(c) for c in board]
        if hole is None:
            r = E.evaluate(b[:2], b[2:])   # river board alone (5 cards)
        else:
            r = E.evaluate(b, [Card.new(c) for c in hole])
        cache[key] = v = (E.get_rank_class(r), r)
        return v
    return fn
