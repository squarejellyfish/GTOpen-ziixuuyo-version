// Study Lab data layer: read-only snapshot access, units, and the
// "Open in GTOpen" staging rules. No DOM here, so tools/test_studylab.mjs
// can exercise it in Node.
//
// Snapshot conventions (tools/studylab/export_snapshot.py): seats use
// GTOpen indexing (0 = OOP, 1 = IP); chips are the source's integer cents;
// node keys are action names joined by '/', '' = street root.

export const STUDY_API = '/api/study/sessions';
export const STALE = Symbol('stale');

const enc = encodeURIComponent;
export const urls = {
  sessions: () => STUDY_API,
  session: sid => `${STUDY_API}/${enc(sid)}`,
  hand: (sid, hid) => `${STUDY_API}/${enc(sid)}/hands/${enc(hid)}`,
  solve: (sid, name) => `${STUDY_API}/${enc(sid)}/solves/${enc(name)}`,
};

/** GET-only snapshot reader with a response cache and per-slot "latest
 *  request wins" guards: a slow response for a node/hand the user already
 *  left resolves to STALE instead of repainting the screen. */
export class StudyStore {
  constructor(fetchFn = (...a) => fetch(...a)) {
    this.fetch = fetchFn;
    this.cache = new Map();
    this.tokens = new Map();
  }

  async get(url) {
    if (!url.startsWith(STUDY_API)) throw new Error('Study Lab reads only /api/study/');
    if (this.cache.has(url)) return this.cache.get(url);
    const p = (async () => {
      const res = await this.fetch(url, { method: 'GET', headers: { Accept: 'application/json' } });
      if (!res.ok) {
        const err = new Error(res.status === 404 ? 'not in the snapshot' : `HTTP ${res.status}`);
        err.status = res.status;
        throw err;
      }
      return res.json();
    })();
    this.cache.set(url, p);
    p.catch(() => this.cache.delete(url)); // retry after a failure
    return p;
  }

  /** Invalidate pending requests in `slot` (their results become STALE). */
  cancel(slot) { this.tokens.set(slot, (this.tokens.get(slot) || 0) + 1); }

  async latest(slot, url) {
    this.cancel(slot);
    const t = this.tokens.get(slot);
    try {
      const data = await this.get(url);
      return this.tokens.get(slot) === t ? data : STALE;
    } catch (e) {
      if (this.tokens.get(slot) !== t) return STALE;
      throw e;
    }
  }
}

// ------------------------------------------------------------------ units

export const sideName = g => (g === 0 ? 'OOP' : 'IP');

export function toBb(cents, bbCents) {
  return bbCents ? cents / bbCents : null;
}

function trim(x) {
  return String(Math.round(x * 1000) / 1000);
}

/** "9c · 4.5bb" (bb part omitted when the stake is unknown). */
export function chips(cents, bbCents) {
  if (cents == null || Number.isNaN(+cents)) return '—';
  const bb = toBb(+cents, bbCents);
  return bb == null ? `${trim(+cents)}c` : `${trim(+cents)}c · ${trim(bb)}bb`;
}

export function pct(x, digits = 1) {
  return x == null || Number.isNaN(+x) ? '—' : `${(100 * x).toFixed(digits)}%`;
}

// ----------------------------------------------------------------- combos

const RANKS = '23456789TJQKA';
const SUITS = 'cdhs';

/** Canonical snapshot key: the two cards sorted as strings (exporter canon). */
export function canon(combo) {
  const a = combo.slice(0, 2), b = combo.slice(2, 4);
  return a <= b ? a + b : b + a;
}

/** Display order: higher rank first ("KhQd"; pairs by suit, "5h5c"). */
export function displayCombo(key) {
  const a = key.slice(0, 2), b = key.slice(2, 4);
  const ra = RANKS.indexOf(a[0]), rb = RANKS.indexOf(b[0]);
  if (ra !== rb) return ra > rb ? a + b : b + a;
  return SUITS.indexOf(a[1]) > SUITS.indexOf(b[1]) ? a + b : b + a;
}

/** Canonical combo keys for a 13x13 class label (AA / AKs / AKo). */
export function classCombos(label) {
  const r1 = label[0], r2 = label[1], kind = label[2] || '';
  const out = [];
  if (r1 === r2) {
    for (let i = 0; i < 4; i++) for (let j = i + 1; j < 4; j++) out.push(canon(r1 + SUITS[i] + r2 + SUITS[j]));
    return out;
  }
  for (const x of SUITS) for (const y of SUITS) {
    if ((kind === 's') !== (x === y)) continue;
    out.push(canon(r1 + x + r2 + y));
  }
  return out;
}

export const nodeKey = path => path.join('/');
export const parentKey = key => (key === '' ? null : key.split('/').slice(0, -1).join('/'));

// ---------------------------------------------------------------- handoff

/** Whether "Open in GTOpen" is available at this node, and why not. */
export function handoffState(solve, key) {
  if (!solve) return { enabled: false, reason: 'No saved solve on this street, so there is no spot to stage.' };
  const h = solve.handoff;
  if (!h || !h.supported) return { enabled: false, reason: (h && h.reason) || 'This saved spot cannot be staged.' };
  if (!(key in solve.nodes)) return { enabled: false, reason: 'This node is not in the saved tree.' };
  if (key !== '') {
    return { enabled: false, reason: `GTOpen Setup starts at a street root. Go to the start of the ${solve.street} (the first decision) to stage this spot; mid-street nodes cannot be staged without inventing ranges.` };
  }
  return { enabled: true, reason: '' };
}

const STREET_INDEX = { flop: 0, turn: 1, river: 2 };
const fmtPct = x => String(Math.round(x * 100) / 100);

/** Bets and raises the hand actually recorded on streets >= `root`, as the
 *  GTOpen menu entry they need: {street, who, list, size, note}. A bet is a
 *  % of the pot before it ('a' when it is the whole stack); an OOP lead
 *  into the previous street's IP aggressor belongs in the donk list (as
 *  GTOpen builds it). Raises are reported, never added (raise menus stay the
 *  source's). */
export function observedSizes(hand, rootStreet) {
  const out = [];
  const root = STREET_INDEX[rootStreet];
  (hand.timeline || []).forEach((t, si) => {
    if (si < root) return;
    let prevAggr = null;
    if (si > root) {
      for (const a of hand.timeline[si - 1].actions) if (a.kind === 'bet' || a.kind === 'raise') prevAggr = a.seat;
    }
    let betSeen = false;
    for (const a of t.actions) {
      const who = a.seat === 0 ? 'oop' : 'ip';
      if (a.kind === 'bet') {
        const allin = a.amount_cents >= t.stack_start_cents;
        const donk = !betSeen && who === 'oop' && si > root && prevAggr === 1;
        out.push({ street: t.street, who, list: donk ? 'donk' : 'bet', size: allin ? 'a' : fmtPct(100 * a.amount_cents / a.pot_before_cents),
          note: `${t.street} ${who.toUpperCase()} bet ${a.amount_cents}c into ${a.pot_before_cents}c${allin ? ' (all-in)' : ''}` });
        betSeen = true;
      } else if (a.kind === 'raise') {
        out.push({ street: t.street, who, list: 'raise', size: null, note: `${t.street} ${who.toUpperCase()} raise to ${a.to_cents}c` });
        betSeen = true;
      }
    }
  });
  return out;
}

function hasSize(list, size) {
  const toks = list.split(/\s+/).filter(Boolean);
  return size === 'a' ? toks.includes('a') : toks.some(t => t !== 'a' && Math.abs(+t - +size) < 0.5);
}

/** Staged Setup values for a solve's street root. Ranges are the saved
 *  config text, verbatim. With useProfile the BET menus of the solved
 *  streets come from the user's sizing profile (a new tree; raises and
 *  donks keep the source menus). */
export function stagedSpot(solve, hand, { useProfile = false } = {}) {
  const h = solve.handoff;
  if (!h || !h.supported) throw new Error('handoff not supported for this solve');
  const sizes = JSON.parse(JSON.stringify(h.sizes));
  const differences = [...h.differences];
  const prof = h.profile_preset;
  let profileUsed = false;
  if (useProfile && prof && prof.bet_sizes_pct) {
    const root = STREET_INDEX[h.street];
    for (const who of ['oop', 'ip']) {
      for (const [st, i] of Object.entries(STREET_INDEX)) {
        if (i < root || !prof.bet_sizes_pct[st]) continue;
        const list = prof.bet_sizes_pct[st].map(String);
        if (prof.include_allin) list.push('a');
        sizes[who][i].bet = list.join(' ');
      }
    }
    // the profile asks to keep observed sizes outside its menus: every bet
    // the hand recorded on a solved street stays offered, and is listed
    const kept = [];
    const raises = [];
    for (const o of observedSizes(hand, h.street)) {
      if (o.list === 'raise') { raises.push(o.note); continue; }
      const row = sizes[o.who][STREET_INDEX[o.street]];
      if (!hasSize(row[o.list], o.size)) {
        row[o.list] = (row[o.list] ? row[o.list] + ' ' : '') + o.size;
        kept.push(`${o.note} → added ${o.size === 'a' ? 'all-in' : o.size + '%'} to ${o.who.toUpperCase()} ${o.street} ${o.list}`);
      } else {
        kept.push(`${o.note} → already offered (${o.size === 'a' ? 'all-in' : '≈' + o.size + '%'})`);
      }
    }
    profileUsed = true;
    differences.unshift(
      `Bet menus replaced by ${prof.label}; raise and donk menus keep the source sizes. This is a different tree: compare results with the archived solve only as a sizing study.`,
      ...(kept.length ? [`Observed sizes kept (review): ${kept.join('; ')}.`] : []),
      ...(raises.length ? [`Observed raises (raise menus unchanged, review): ${raises.join('; ')}.`] : []),
    );
  }
  return {
    source: { session: hand.session, hand: hand.id, street: h.street, solve: solve.name, hero: hand.hero.combo },
    board: h.board.match(/.{2}/g),
    units: h.units, bb_cents: h.bb_cents,
    starting_pot: h.starting_pot, effective_stack: h.effective_stack,
    pot_cents: h.pot_cents, stack_cents: h.stack_cents,
    rake_pct: h.rake_pct, rake_cap: h.rake_cap,
    allin_threshold_pct: h.allin_threshold_pct, add_allin: h.add_allin,
    range_oop: h.range_oop, range_ip: h.range_ip, range_note: h.range_note,
    positions: h.positions, sizes, source_menus: h.source_menus,
    differences, profile_used: profileUsed, profile: prof || null,
  };
}

/** The /api/spot body a staged spot builds (Setup's request shape). */
export function spotRequestFromStage(st) {
  return {
    board: st.board.join(''),
    range_oop: st.range_oop,
    range_ip: st.range_ip,
    starting_pot: st.starting_pot,
    effective_stack: st.effective_stack,
    rake_pct: st.rake_pct,
    rake_cap: st.rake_cap,
    allin_threshold: st.allin_threshold_pct,
    add_allin: st.add_allin,
    max_raises: 10,
    oop: st.sizes.oop.map(s => ({ bet: s.bet, raise: s.raise, donk: s.donk })),
    ip: st.sizes.ip.map(s => ({ bet: s.bet, raise: s.raise, donk: s.donk })),
  };
}

/** Setup keeps an applied exact range while its grid is untouched: the grid
 *  (f32, 3-decimal text) would round 1e-7 weights to zero. Any grid edit
 *  changes the grid text and the edited grid wins. */
export function exactRangeText(exact, gridText) {
  return exact && exact.gridText === gridText ? exact.text : gridText;
}
