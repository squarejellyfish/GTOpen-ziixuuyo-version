"""Cards, combos and range strings.

Range syntax accepted from users (all validated, then re-emitted in the
upstream TexasSolver syntax that `PrivateRangeConverter.cpp` understands):

  AA  AKs  AKo  AK        rank classes (AK = suited + offsuit)
  AhKd                    exact combo
  55+  A2s+  ATo+  K9s+   "plus" shorthands from the user's opening chart
  22-55  A2s-A5s          dash spans (same kicker family)
  any token :w            weight 0 < w <= 1 (upstream drops w <= 0.005)
"""
import itertools
import re

RANKS = '23456789TJQKA'
SUITS = 'cdhs'
RANK_VALUE = {r: i for i, r in enumerate(RANKS)}
CARD_RE = re.compile(r'^[2-9TJQKA][cdhs]$')
COMBO_RE = re.compile(r'^[2-9TJQKA][cdhs][2-9TJQKA][cdhs]$')
UPSTREAM_DROP_WEIGHT = 0.005
MAX_RANGE_CHARS = 40000


class RangeError(ValueError):
    pass


def card_ok(c):
    return isinstance(c, str) and bool(CARD_RE.match(c))


def canon(combo):
    """Order-independent key: the two cards sorted lexicographically (as the
    session adapters do)."""
    a, b = combo[:2], combo[2:]
    return a + b if a <= b else b + a


def combo_class(combo):
    """13x13 class label, e.g. AKs / AKo / 77."""
    a, b = combo[:2], combo[2:]
    if RANK_VALUE[a[0]] < RANK_VALUE[b[0]]:
        a, b = b, a
    if a[0] == b[0]:
        return a[0] + b[0]
    return a[0] + b[0] + ('s' if a[1] == b[1] else 'o')


def class_combos(label):
    """All 4-char combos for a class label (canonical keys)."""
    r1, r2 = label[0], label[1]
    out = []
    if r1 == r2:
        for x, y in itertools.combinations(SUITS, 2):
            out.append(canon(r1 + x + r2 + y))
        return out
    kind = label[2] if len(label) == 3 else ''
    for x, y in itertools.product(SUITS, repeat=2):
        if kind == 's' and x != y:
            continue
        if kind == 'o' and x == y:
            continue
        out.append(canon(r1 + x + r2 + y))
    return out


def grid_labels():
    """Row-major 13x13 labels, A first. Upper-right suited, lower-left offsuit."""
    order = RANKS[::-1]
    rows = []
    for i, a in enumerate(order):
        row = []
        for j, b in enumerate(order):
            if i == j:
                row.append(a + b)
            elif i < j:
                row.append(a + b + 's')
            else:
                row.append(b + a + 'o')
        rows.append(row)
    return rows


ALL_CLASSES = [label for row in grid_labels() for label in row]


def all_combos():
    deck = [r + s for r in RANKS for s in SUITS]
    return [canon(a + b) for a, b in itertools.combinations(deck, 2)]


def _hi_lo(label):
    a, b = label[0], label[1]
    if RANK_VALUE[a] < RANK_VALUE[b]:
        a, b = b, a
    return a, b


def _expand_token(tok):
    """Return list of (class-or-combo token in upstream syntax) for one user
    token without weight. Raises RangeError."""
    if COMBO_RE.match(tok):
        if tok[:2] == tok[2:]:
            raise RangeError(f'duplicate card in combo {tok}')
        return [tok]
    m = re.match(r'^([2-9TJQKA])([2-9TJQKA])([so]?)(\+?)$', tok)
    if m:
        a, b, kind, plus = m.groups()
        if a == b:
            if kind:
                raise RangeError(f'pair cannot be suited/offsuit: {tok}')
            if not plus:
                return [a + b]
            return [r + r for r in RANKS[RANK_VALUE[a]:]]
        hi, lo = _hi_lo(a + b)
        if not plus:
            return [hi + lo + kind]
        # A2s+ -> A2s..AKs (kicker climbs to just below the high card)
        return [hi + r + kind for r in RANKS[RANK_VALUE[lo]:RANK_VALUE[hi]]]
    m = re.match(r'^([2-9TJQKA])([2-9TJQKA])([so]?)-([2-9TJQKA])([2-9TJQKA])([so]?)$', tok)
    if m:
        a1, b1, k1, a2, b2, k2 = m.groups()
        if k1 != k2:
            raise RangeError(f'span ends differ in suitedness: {tok}')
        if a1 == b1 and a2 == b2:
            lo, hi = sorted([RANK_VALUE[a1], RANK_VALUE[a2]])
            if k1:
                raise RangeError(f'pair span cannot be suited/offsuit: {tok}')
            return [r + r for r in RANKS[lo:hi + 1]]
        h1, l1 = _hi_lo(a1 + b1)
        h2, l2 = _hi_lo(a2 + b2)
        if h1 != h2 or a1 == b1 or a2 == b2:
            raise RangeError(f'span must keep the same high card: {tok}')
        lo, hi = sorted([RANK_VALUE[l1], RANK_VALUE[l2]])
        return [h1 + r + k1 for r in RANKS[lo:hi + 1] if r != h1]
    raise RangeError(f'unrecognised range token {tok!r} (use e.g. AA, AKs, AKo, AhKd, 55+, A2s+, 22-55; ranks upper-case, suits c/d/h/s)')


def parse_range(text, board=(), *, drop_upstream=True):
    """Parse a range string into {canon_combo: weight}.

    Later tokens override earlier ones for the same combo (exact combos can
    therefore refine a class). Board collisions are removed. Weights <= 0.005
    are dropped when `drop_upstream`, mirroring the upstream parser."""
    if not isinstance(text, str):
        raise RangeError('range must be a string')
    if len(text) > MAX_RANGE_CHARS:
        raise RangeError('range is too long')
    if re.search(r'[^0-9A-Za-z+:.,\-\s]', text):
        raise RangeError('range contains characters outside A-Z, 0-9, + - : . ,')
    board = set(board)
    out = {}
    for raw in re.split(r'[,\s]+', text.strip()):
        if not raw:
            continue
        tok, _, wt = raw.partition(':')
        if wt:
            if not re.match(r'^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][-+]?\d+)?$', wt):
                raise RangeError(f'bad weight in {raw!r}')
            w = float(wt)
            if not (0 <= w <= 1):
                raise RangeError(f'weight must be within 0..1: {raw!r}')
        else:
            w = 1.0
        for t in _expand_token(tok):
            combos = [canon(t)] if len(t) == 4 else class_combos(t)
            for c in combos:
                out[c] = w
    result = {}
    for c, w in out.items():
        if c[:2] in board or c[2:] in board:
            continue
        if w <= 0 or (drop_upstream and w <= UPSTREAM_DROP_WEIGHT):
            continue
        result[c] = w
    return result


def range_to_upstream(text):
    """Validate and re-emit a range in a form the upstream CLI accepts.

    Upstream rejects a combo that appears twice (overlapping tokens such as
    `AK,AKs:0.5`), so the text is first resolved to one weight per combo
    (later tokens override earlier ones), then serialised without overlap:
    a whole class token when every combo of the class shares one weight,
    otherwise exact 4-char combos. No board filtering here (upstream filters
    itself). Returns (string, has_exact)."""
    weights = parse_range(text, drop_upstream=False)
    if not weights:
        raise RangeError('range is empty')
    parts = []
    has_exact = False
    for label in ALL_CLASSES:
        combos = class_combos(label)
        present = [weights.get(c) for c in combos]
        if all(w is None for w in present):
            continue
        if all(w is not None for w in present) and len(set(present)) == 1:
            w = present[0]
            parts.append(label if w == 1 else f'{label}:{w:.6g}')
            continue
        for c, w in zip(combos, present):
            if w is not None:
                has_exact = True
                parts.append(c if w == 1 else f'{c}:{w:.6g}')
    out = ','.join(parts)
    if not re.match(r'^[0-9A-Za-z:.,eE+-]+$', out):
        raise RangeError('internal: unsafe range output')
    return out, has_exact


def classes_in(text):
    """Set of 13x13 class labels with any positive weight (grid preview)."""
    return {combo_class(c) for c in parse_range(text, drop_upstream=False)}
