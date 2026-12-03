// Study Lab hand tracker: the pure logic (formatting, filtering, sorting,
// paging, the Results series, the replayer's steps and seat layout). No DOM
// here, so Node can test it: `node tools/test_hand_lab.mjs`.

export const COLOURS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'];
export const COLOUR_HEX = { red: '#d9534f', orange: '#f28c26', yellow: '#e3c34a', green: '#43984a', blue: '#3d86c6', purple: '#9b6ad6' };
export const POT_TYPES = ['Preflop', 'Limped', 'SRP', '3-bet', '4-bet', '5-bet+'];
export const POSITION_ORDER = ['UTG', 'UTG1', 'MP', 'LJ', 'HJ', 'CO', 'BTN', 'SB', 'BB'];
export const PAGE_SIZE = 100;
export const STREET_NAMES = ['preflop', 'flop', 'turn', 'river'];
const SUIT_GLYPH = { c: '♣', d: '♦', h: '♥', s: '♠' };
const RANKS = '23456789TJQKA';

export const esc = x => String(x ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** bb with 2 decimals, `+` on wins when `sign`: fmtBb(250, 2, true) → "+125.00". */
export function fmtBb(cents, bbCents, sign = false) {
  const v = cents / bbCents;
  const s = (Math.abs(v) < 0.005 ? 0 : v).toFixed(2);
  return sign && v >= 0.005 ? `+${s}` : s;
}

/** A short bb amount, trailing zeros dropped: 4 → "2", 23 → "11.5". */
export const bbShort = (cents, bbCents) => String(+(cents / bbCents).toFixed(2));

/** Seat-panel text for an action: "Raise 2", "Bet 11.5", "Call", "Fold (all-in)". */
export function actionText(a, bbCents) {
  const base = a.kind === 'fold' ? 'Fold'
    : a.kind === 'check' ? 'Check'
    : a.kind === 'call' ? 'Call'
    : a.kind === 'bet' ? `Bet ${bbShort(a.amount_cents, bbCents)}`
    : `Raise ${bbShort(a.to_cents, bbCents)}`;
  return a.allin ? `${base} (all-in)` : base;
}

/** "Kc 8d" → ["Kc", "8d"], higher rank first (the table's display order). */
export function sortCards(str) {
  const cs = Array.isArray(str) ? [...str] : String(str || '').split(' ').filter(Boolean);
  return cs.sort((a, b) => RANKS.indexOf(b[0]) - RANKS.indexOf(a[0]));
}

/** Compact suit-coloured card text for the table (uses `.suit-*`). */
export const cardsHtml = cards =>
  (Array.isArray(cards) ? cards : String(cards || '').split(' ').filter(Boolean))
    .map(c => `<span class="suit-${c[1]}">${c[0]}${SUIT_GLYPH[c[1]] || ''}</span>`).join('');

export const cardText = c => `${c[0]}${SUIT_GLYPH[c[1]] || ''}`;

/** Hand strength sort key: pairs by rank, then the high card, the low card,
 *  suited above offsuit (AA > KK > … > 22 > AKs > AKo > AQs …). A simple
 *  rank key, not the 169-class equity order. */
export function handKey(str) {
  const [a, b] = sortCards(str);
  if (!a || !b) return -1;
  const hi = RANKS.indexOf(a[0]), lo = RANKS.indexOf(b[0]);
  return (hi === lo ? 1000 : 0) + hi * 13 + lo + (a[1] === b[1] ? 0.5 : 0);
}

/** The action-column text for one street of a row. */
/** The action-column text for one street of a row ("—" for an all-in run-out). */
export const actionString = (row, i) => (row.allin_runout?.[i] ? '—' : row.actions?.[i] || '');

/** "2026/11/30 22:17:41" → "2026-11-30" (compared with `<input type=date>`). */
export const dayOf = playedAt => String(playedAt || '').slice(0, 10).replaceAll('/', '-');

/** Local date of a unix-seconds time: "2026/12/03 14:02". */
export function fmtUnix(secs) {
  if (!secs) return '';
  const d = new Date(secs * 1000), p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** Quick date ranges for the [All · Today · 7d · 30d] buttons. */
export function quickRange(kind, now = new Date()) {
  if (kind === 'all') return { from: '', to: '' };
  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const days = { today: 0, '7d': 6, '30d': 29 }[kind] ?? 0;
  const from = new Date(now.getFullYear(), now.getMonth(), now.getDate() - days);
  return { from: iso(from), to: iso(now) };
}

/** Rows that pass every filter; empty / missing keys do not filter. */
export function filterHands(rows, f = {}) {
  return rows.filter(r => {
    const day = dayOf(r.played_at);
    if (f.from && day < f.from) return false;
    if (f.to && day > f.to) return false;
    if (f.uploader && r.uploader !== f.uploader) return false;
    if (f.position && r.position !== f.position) return false;
    if (f.potType && r.pot_type !== f.potType) return false;
    if (f.tag === 'none' ? r.tag : f.tag && r.tag !== f.tag) return false;
    if (f.session && !(r.sessions || []).includes(f.session)) return false;
    return true;
  });
}

/** Column definitions: `type` decides the first sort direction (numbers and
 *  dates descending, text ascending); `val` is the sort value. */
export const COLUMNS = [
  { key: 'tag', label: 'Tag', type: 'text', val: r => r.tag ? COLOURS.indexOf(r.tag) : 99 },
  { key: 'date', label: 'Date', type: 'date', val: r => r.played_at },
  { key: 'site', label: 'Site', type: 'text', val: r => r.site },
  { key: 'position', label: 'Position', type: 'text', val: r => { const i = POSITION_ORDER.indexOf(r.position); return i < 0 ? 50 : i; } },
  { key: 'hand', label: 'Hand', type: 'num', val: r => handKey(r.hero_cards) },
  { key: 'board', label: 'Board', type: 'text', val: r => `${String((r.board || '').split(' ').filter(Boolean).length)}|${r.board}` },
  { key: 'pot_type', label: 'Pot type', type: 'text', val: r => POT_TYPES.indexOf(r.pot_type) },
  { key: 'preflop', label: 'Preflop', type: 'text', val: r => actionString(r, 0) },
  { key: 'flop', label: 'Flop', type: 'text', val: r => actionString(r, 1) },
  { key: 'turn', label: 'Turn', type: 'text', val: r => actionString(r, 2) },
  { key: 'river', label: 'River', type: 'text', val: r => actionString(r, 3) },
  { key: 'pot', label: 'Pot (bb)', type: 'num', val: r => r.pot_cents / r.bb_cents },
  { key: 'net', label: 'Win/Loss (bb)', type: 'num', val: r => r.net_cents / r.bb_cents },
  { key: 'stakes', label: 'Stakes', type: 'num', val: r => r.bb_cents },
  { key: 'rake', label: 'Rake (bb)', type: 'num', val: r => r.rake_cents / r.bb_cents },
  { key: 'filename', label: 'Filename', type: 'text', val: r => r.filename },
  { key: 'eff', label: 'Eff. stack (bb)', type: 'num', val: r => r.eff_stack_cents / r.bb_cents },
  { key: 'players', label: 'Players', type: 'num', val: r => r.players },
  { key: 'source', label: 'Source', type: 'text', val: r => r.source },
  { key: 'uploader', label: 'Uploader', type: 'text', val: (r, names) => (names?.[r.uploader] ?? r.uploader ?? '').toLowerCase() },
];
const COL = Object.fromEntries(COLUMNS.map(c => [c.key, c]));

/** The direction a first click on a header sorts in: -1 descending, 1 ascending. */
export const firstDir = key => (COL[key]?.type === 'text' ? 1 : -1);

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Sorted copy; ties by date (newest first), then hand id. */
export function sortHands(rows, key = 'date', dir = -1, names = {}) {
  const col = COL[key] || COL.date;
  return rows
    .map(r => [col.val(r, names), r])
    .sort((x, y) => cmp(x[0], y[0]) * dir || cmp(y[1].played_at, x[1].played_at) || cmp(x[1].id, y[1].id))
    .map(x => x[1]);
}

/** Sessions sort: day, tracked, filename, uploaded, uploader. */
export const SESSION_COLUMNS = [
  { key: 'day', label: 'Day played', type: 'date', val: s => s.day_first || '' },
  { key: 'tracked', label: 'Tracked', type: 'num', val: s => s.tracked },
  { key: 'filename', label: 'Filename', type: 'text', val: s => s.filename.toLowerCase() },
  { key: 'uploaded', label: 'Date uploaded', type: 'date', val: s => s.uploaded_at },
  { key: 'uploader', label: 'Uploader', type: 'text', val: (s, names) => (names?.[s.uploader] ?? s.uploader).toLowerCase() },
];
export function sortSessions(list, key = 'day', dir = -1, names = {}) {
  const col = SESSION_COLUMNS.find(c => c.key === key) || SESSION_COLUMNS[0];
  return [...list].sort((a, b) => cmp(col.val(a, names), col.val(b, names)) * dir || cmp(b.uploaded_at, a.uploaded_at) || cmp(a.key, b.key));
}
export const sessionFirstDir = key => ((SESSION_COLUMNS.find(c => c.key === key)?.type) === 'text' ? 1 : -1);

/** "2026/11/30" or "2026/11/30 – 2026/12/01". */
export const dayRange = s => !s.day_first ? '' : s.day_last && s.day_last !== s.day_first ? `${s.day_first} – ${s.day_last}` : s.day_first;

export const pageCount = (n, size = PAGE_SIZE) => Math.max(1, Math.ceil(n / size));
/** Rows of page `n` (1-based). */
export const page = (rows, n, size = PAGE_SIZE) => rows.slice((n - 1) * size, n * size);
/** The page that holds row index `i`. */
export const pageOf = (i, size = PAGE_SIZE) => Math.floor(i / size) + 1;

/** Page numbers to show: 1 … around the current … last (0 = a gap). */
export function pagerItems(cur, total) {
  const keep = new Set([1, total, cur - 1, cur, cur + 1].filter(p => p >= 1 && p <= total));
  const out = [];
  [...keep].sort((a, b) => a - b).forEach((p, i, arr) => { if (i && p - arr[i - 1] > 1) out.push(0); out.push(p); });
  return out;
}

/** Header checkbox state for the rows on this page. */
export function headerState(pageRows, selected) {
  const n = pageRows.filter(r => selected.has(r.id ?? r.key)).length;
  return n === 0 ? 'none' : n === pageRows.length ? 'all' : 'some';
}

/** Shift-click: ids from the last clicked row to this one, on the page. */
export function rangeIds(pageIds, fromId, toId) {
  const a = pageIds.indexOf(fromId), b = pageIds.indexOf(toId);
  if (a < 0 || b < 0) return [toId];
  return pageIds.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** Previous / next hand in the table's order, crossing pages. */
export function stepHand(orderedIds, id, delta, size = PAGE_SIZE) {
  const i = orderedIds.indexOf(id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= orderedIds.length) return null;
  return { id: orderedIds[j], page: pageOf(j, size) };
}

/** What the NOTE BOX opens with for these rows: a shared tag (or
 *  undefined when they differ) and the shared note (null when they differ). */
export function noteInitial(rows) {
  const tags = new Set(rows.map(r => r.tag ?? null));
  const notes = new Set(rows.map(r => r.note ?? ''));
  return { tag: tags.size === 1 ? [...tags][0] : undefined, note: notes.size === 1 ? [...notes][0] : null };
}

/** The POST /api/hands/note body SAVE sends: only the fields changed.
 *  `tag` is undefined when no swatch was clicked (null = None). */
export function noteBody(ids, initial, tag, text) {
  const body = { ids };
  if (tag !== undefined) body.tag = tag;
  if (text !== (initial.note ?? '')) body.note = text;
  return body;
}

/** Results series, chronological (date, then id): cumulative bb from 0. */
export function resultSeries(rows) {
  const ordered = [...rows].sort((a, b) => cmp(a.played_at, b.played_at) || cmp(a.id, b.id));
  const net = [0], ev = [0];
  for (const r of ordered) {
    net.push(net[net.length - 1] + r.net_cents / r.bb_cents);
    ev.push(ev[ev.length - 1] + r.allin_ev_cents / r.bb_cents);
  }
  return { rows: ordered, net, ev };
}

/** The Results stat strip. */
export function resultStats(rows) {
  const n = rows.length;
  let net = 0, ev = 0, rake = 0;
  for (const r of rows) {
    net += r.net_cents / r.bb_cents;
    ev += r.allin_ev_cents / r.bb_cents;
    if (r.net_cents > 0) rake += r.rake_cents / r.bb_cents;
  }
  return { hands: n, net, bb100: n ? net / n * 100 : 0, ev, ev100: n ? ev / n * 100 : 0, rake };
}

/** One-line summary for the NOTE BOX: "BTN · A♠K♦ · SRP · +12.50 bb · 2026/11/30 22:17". */
export const handSummary = r =>
  `${r.position} · ${sortCards(r.hero_cards).map(cardText).join('')} · ${r.pot_type} · ${fmtBb(r.net_cents, r.bb_cents, true)} bb · ${String(r.played_at).slice(0, 16)}`;

// ---------------------------------------------------------------------------
// Replayer
// ---------------------------------------------------------------------------

/** Seat positions around the oval (percent of the table box): Hero at the
 *  bottom centre, the other seats clockwise in seat order. The default
 *  radii put the seats on the oval drawn by `.lr-oval`. */
export function seatSlots(n, heroIndex, rx = 37.5, ry = 36) {
  return Array.from({ length: n }, (_, i) => {
    const k = ((i - heroIndex) % n + n) % n;
    const a = Math.PI / 2 + k * 2 * Math.PI / n; // screen y points down: increasing angle = clockwise
    return { left: +(50 + rx * Math.cos(a)).toFixed(3), top: +(50 + ry * Math.sin(a)).toFixed(3) };
  });
}

/** Every state of the table, so jumping is indexing. Players are in seat
 *  order; `pot_before_street_cents` is the money in the middle, `pot_cents`
 *  adds the bets in front of the players. */
export function replaySteps(d) {
  const players = [...d.players].sort((a, b) => a.seat - b.seat);
  const idx = Object.fromEntries(players.map((p, i) => [p.seat, i]));
  const pos = seat => players[idx[seat]]?.position ?? '?';
  const st = players.map(p => ({ seat: p.seat, stack_cents: p.stack_cents, bet_cents: 0, folded: false, cards: p.is_hero ? p.cards : null, won_cents: 0 }));
  let middle = d.cash_drop_cents || 0; // room money already in the pot (GG Cash Drop)
  const board = [];
  const steps = [];
  const snap = (street, kind, actor, label, extra = {}) => {
    const bets = st.reduce((s, p) => s + p.bet_cents, 0);
    steps.push({ street, kind, actor, label, board: [...board], pot_cents: middle + bets, pot_before_street_cents: middle, players: st.map(p => ({ ...p })), ...extra });
  };
  for (const p of d.posts || []) {
    const s = st[idx[p.seat]];
    s.stack_cents -= p.amount_cents;
    if (p.kind === 'ante' || p.kind === 'missed') middle += p.amount_cents;
    else s.bet_cents += p.amount_cents;
  }
  snap('preflop', 'start', null, d.cash_drop_cents ? `Blinds posted · Cash Drop ${bbShort(d.cash_drop_cents, d.bb_cents)} BB` : 'Blinds posted · cards dealt');
  d.streets.forEach((street, k) => {
    if (k > 0) {
      for (const s of st) { middle += s.bet_cents; s.bet_cents = 0; }
      board.push(...street.cards);
      snap(street.street, 'deal', null, `${street.street.toUpperCase()} · ${street.cards.map(cardText).join(' ')}`, { cards: street.cards });
    }
    for (const a of street.actions) {
      const s = st[idx[a.seat]];
      const before = s.stack_cents;
      if (a.kind === 'fold') { s.folded = true; s.cards = null; }
      if (a.amount_cents) { s.stack_cents -= a.amount_cents; s.bet_cents += a.amount_cents; }
      snap(street.street, 'action', a.seat, `${pos(a.seat)} · ${actionText(a, d.bb_cents).toUpperCase()}`, { action: a, stack_before_cents: before });
    }
    for (const u of street.uncalled || []) {
      const s = st[idx[u.seat]];
      s.stack_cents += u.amount_cents;
      s.bet_cents -= u.amount_cents;
      snap(street.street, 'uncalled', u.seat, `Uncalled ${bbShort(u.amount_cents, d.bb_cents)} BB returned to ${pos(u.seat)}`);
    }
  });
  // showdown: shown cards turn face up, the pot (less the fees) is paid out
  for (const s of st) { middle += s.bet_cents; s.bet_cents = 0; }
  const shown = Object.fromEntries((d.showdown || []).filter(x => x.shown && x.cards).map(x => [x.seat, x.cards]));
  for (const x of d.showdown || []) {
    const s = st[idx[x.seat]];
    s.won_cents = x.collected_cents;
    s.stack_cents += x.collected_cents;
    middle -= x.collected_cents;
  }
  for (const s of st) if (shown[s.seat] && !s.folded) s.cards = shown[s.seat];
  const paidOut = middle;
  middle = 0;
  snap(d.streets[d.streets.length - 1].street, 'showdown', null, 'SHOWDOWN', { fees_cents: paidOut, final_pot_cents: d.pot_cents });
  return steps;
}

/** Where the replayer opens: step 0 for a preflop-only hand, else Hero's
 *  first voluntary action. */
export function replayStart(d, steps) {
  if (d.streets.length < 2) return 0;
  const hero = d.players.find(p => p.is_hero)?.seat;
  const i = steps.findIndex(s => s.kind === 'action' && s.actor === hero);
  return i < 0 ? 0 : i;
}
