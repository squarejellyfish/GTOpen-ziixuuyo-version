// Study Lab: read-only review of exported historical study sessions,
// drawn with GTOpen's own components (library items, action ribbons, act
// tiles, 13x13 matrices). Every request is a GET under /api/study/ (see
// StudyStore); "Open in GTOpen" only hands a staged spot to Setup.

import { cellInfo, SUIT_GLYPH } from './cards.js';
import { cardChip, computeActionColors } from './browse.js';
import {
  StudyStore, STALE, urls, chips, pct, sideName, classCombos, displayCombo, canon,
  nodeKey, parentKey, handoffState, stagedSpot,
} from './study_data.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const RANGE_COLOR = '#f28c26';
const TYPE_LABEL = {
  fold: 'Fold — hand ends',
  showdown: 'Showdown — river action closed',
  next_street_not_exported: 'Street closed — the next street is a separate saved solve',
  chance: 'Next card (not exported in this street solve)',
};

function cardsHtml(cards) {
  return (cards || []).map(c => `<span class="suit-${c[1]}">${esc(c[0])}${SUIT_GLYPH[c[1]] || ''}</span>`).join('');
}
const comboHtml = c => cardsHtml([c.slice(0, 2), c.slice(2, 4)]);

export function initStudyLab({ onOpenInGTOpen, toast, store = new StudyStore() }) {
  // sid/hid/street = what the user asked for; session/hand/solve = what is
  // loaded. `active` is false while the GTOpen section is shown: suspend()
  // cancels every pending load, so a late success OR failure can neither
  // repaint the Lab nor touch the URL of the native section.
  const S = { sessions: null, sid: null, session: null, hid: null, hand: null, street: null, solve: null, key: '', cell: null, bucketSeat: null, bucketKind: 'group', active: false };
  const SLOTS = ['sessions', 'session', 'hand', 'solve'];
  const live = r => r !== STALE && S.active;

  function setHash() {
    if (!S.active || !S.sid) return;
    const parts = [S.sid, S.hid, S.hid && S.street].filter(Boolean).map(encodeURIComponent);
    history.replaceState(null, '', `#study/${parts.join('/')}`);
  }

  function suspend() {
    S.active = false;
    SLOTS.forEach(k => store.cancel(k));
  }

  // ------------------------------------------------------------ library

  /** Enter (or re-enter) the Lab. `route` comes from a #study/… link; with no
   *  route the Lab resumes whatever the user last asked for, reloading
   *  anything a suspend() cancelled half way. */
  async function open(route = []) {
    S.active = true;
    if (!S.sessions || S.sessions.error) {
      let idx;
      try { idx = await store.latest('sessions', urls.sessions()); } catch (e) { idx = { error: e.message }; }
      if (!live(idx)) return;
      S.sessions = idx;
      renderSessions();
    }
    const [sid, hid, street] = route.length ? route : [S.sid, S.hid, S.street];
    if (!sid) {
      if (S.sessions?.sessions?.length === 1) await selectSession(S.sessions.sessions[0].id);
      return;
    }
    if (sid !== S.session?.id) await selectSession(sid, hid, street);
    else if (hid && hid !== S.hand?.id) await selectHand(hid, street);
    else if (S.hand && (street || S.street) && (street || S.street) !== S.solve?.street) await selectStreet(street || S.street);
    else setHash();
  }

  function renderSessions() {
    const el = $('st-sessions');
    const rows = S.sessions?.sessions || [];
    if (S.sessions?.error) { el.innerHTML = `<div class="rep-empty dim">Study Lab API unavailable: ${esc(S.sessions.error)}</div>`; return; }
    if (!rows.length) {
      el.innerHTML = '<div class="rep-empty dim">No exported study sessions. Export one with <code>tools/studylab/export_snapshot.py</code> (see docs/study_lab.md).</div>';
      $('st-empty').innerHTML = '<h2>Study Lab</h2><p>No snapshot is available on this server.</p>';
      return;
    }
    el.innerHTML = '';
    rows.forEach(s => {
      const b = document.createElement('button');
      b.className = 'report-item' + (s.id === S.sid ? ' active' : '');
      b.setAttribute('role', 'listitem');
      b.innerHTML = `<b>${esc(s.title)}</b>
        <span class="report-context">${s.test_fixture ? 'TEST FIXTURE · ' : ''}${s.hands} hands · ${s.street_solves} street solves${s.flags ? ` · ${s.flags} review flags` : ''}</span>
        <span class="report-state">source session ${esc(s.source_session || '—')}${s.stakes ? ` · stakes ${s.stakes.sb_cents}c/${s.stakes.bb_cents}c` : ''}</span>`;
      b.addEventListener('click', () => selectSession(s.id));
      el.appendChild(b);
    });
    if (!S.sid) $('st-empty').innerHTML = '<h2>Study Lab</h2><p>Select a session, then a hand.</p>';
  }

  async function selectSession(sid, hid, street) {
    // keep the requested hand/street: if this load is cancelled (section
    // left), re-entry resumes the same deep link
    S.sid = sid; S.hid = hid || null; S.street = street || null; S.hand = null; S.solve = null; S.session = null;
    store.cancel('hand'); store.cancel('solve');
    renderSessions();
    $('st-hand').classList.add('hidden');
    $('st-empty').classList.remove('hidden');
    $('st-empty').innerHTML = `<h2>Study Lab</h2><p>Loading session ${esc(sid)}…</p>`;
    $('st-hands').innerHTML = '<div class="rep-empty dim">loading…</div>';
    $('st-notes').innerHTML = '';
    let ses;
    try { ses = await store.latest('session', urls.session(sid)); } catch (e) {
      if (!S.active) return;
      $('st-hands').innerHTML = '';
      $('st-empty').innerHTML = `<h2>Study Lab</h2><p>Session ${esc(sid)} could not be loaded: ${esc(e.message)}.</p>`;
      return;
    }
    if (!live(ses)) return;
    S.session = ses;
    renderHands();
    renderNotes();
    const first = hid || ses.hands[0]?.id;
    if (first) await selectHand(first, street);
  }

  function renderHands() {
    const el = $('st-hands');
    const ses = S.session;
    $('st-hand-count').textContent = ses.hands.length;
    el.innerHTML = ses.scope ? `<div class="study-scope dim">${esc(ses.scope)}</div>` : '';
    ses.hands.forEach(h => {
      const b = document.createElement('button');
      // .study-item scopes the inline card styling: native .report-item
      // lines stay block-level, card glyphs inside a .study-line stay inline
      b.className = 'report-item study-item' + (h.id === S.hid ? ' active' : '');
      b.setAttribute('role', 'listitem');
      // source headlines already open with the hero's cards
      b.innerHTML = `<b>${h.headline ? esc(h.headline) : `<span class="study-combo">${comboHtml(h.hero)}</span> #${esc(h.id)}`}</b>
        <span class="study-line report-context">${esc(h.hero_seat)} ${esc(h.hero_side)} vs ${esc(h.villain_seat)} · <span class="study-board-inline" aria-label="full runout">${cardsHtml(h.board)}</span></span>
        <span class="study-line report-state">#${esc(h.id)} · solved ${h.streets_solved.join('/') || 'none'}${h.flags ? ` · <span class="study-flag">${h.flags} flag${h.flags > 1 ? 's' : ''}</span>` : ''}${h.capped.length ? ` · ${h.capped.join('/')} capped above target` : ''}</span>`;
      b.addEventListener('click', () => selectHand(h.id));
      el.appendChild(b);
    });
  }

  function renderNotes() {
    const ses = S.session;
    const notes = ses.notes.map(n => `<div class="study-note">${n.html}<div class="study-src">${esc(n.source)}</div></div>`).join('');
    const op = ses.opening_profile;
    const prof = op ? `<details class="rep-settings"><summary>Your opening profile (${esc(op.observed)}) — reference only</summary>
      <p class="dim">${esc(op.source)}. Scope: ${esc(op.scope)}. Not used by the archived solves.</p>
      ${Object.entries(op.ranges || {}).map(([k, v]) => `<div class="mono study-kv"><b>${esc(k)}</b> ${esc(v)}</div>`).join('')}
      <div class="study-src">${esc(op.source_file)}</div></details>` : '';
    const dropped = ses.notes_dropped?.length ? `<details class="rep-settings"><summary>${ses.notes_dropped.length} source notes not copied</summary>${ses.notes_dropped.map(d => `<div class="study-src">${esc(d.source)} — ${esc(d.reason)}</div>`).join('')}</details>` : '';
    $('st-notes').innerHTML = `<p class="dim">${esc(ses.read_only)}</p>${notes}${prof}${dropped}
      <div class="study-src">Flag rule: ${esc(ses.flag_rule)} · source manifest sha256 ${esc(ses.source_manifest_sha256.slice(0, 16))}… · exporter v${esc(ses.exporter_version)}</div>`;
  }

  // ---------------------------------------------------------------- hand

  /** Placeholder while a hand loads or after it failed: nothing from the
   *  previous hand stays on screen. */
  function renderHandPending(hid, msg) {
    const row = S.session?.hands.find(h => h.id === hid);
    $('st-empty').classList.add('hidden');
    $('st-hand').classList.remove('hidden');
    $('st-head').innerHTML = `<div class="study-title"><h1>${esc(row?.headline || `Hand ${hid}`)}</h1><div class="dim">#${esc(hid)} · ${esc(msg)}</div></div>`;
    $('st-timeline').innerHTML = '';
    $('st-narrative').innerHTML = '';
    $('st-shot').innerHTML = '';
    $('st-streets').innerHTML = '';
    showPending(msg, null);
  }

  async function selectHand(hid, street) {
    S.hid = hid; S.hand = null; S.solve = null; S.street = street || null;
    store.cancel('solve');
    renderHands();
    renderHandPending(hid, 'loading hand…');
    setHash();
    let hand;
    try { hand = await store.latest('hand', urls.hand(S.sid, hid)); } catch (e) {
      if (S.active && S.hid === hid) renderHandPending(hid, `hand could not be loaded: ${e.message}`);
      return;
    }
    if (!live(hand) || S.hid !== hid) return;
    S.hand = hand;
    S.bucketSeat = hand.hero.gto_seat;
    $('st-empty').classList.add('hidden');
    $('st-hand').classList.remove('hidden');
    renderHead();
    renderTimeline();
    renderNarrative();
    renderShot();
    const solved = hand.streets.filter(s => s.solve).map(s => s.street);
    const flagged = hand.streets.find(s => (s.decisions || []).some(d => d.flag));
    await selectStreet(street && solved.includes(street) ? street : (flagged?.street || solved[0] || null));
  }

  function renderHead() {
    const h = S.hand, bb = h.stakes?.bb_cents;
    const el = $('st-head');
    el.innerHTML = `<div class="study-headrow">
        <div class="study-hero-cards" aria-label="Hero hole cards"></div>
        <div class="study-title"><h1>${esc(h.headline || `Hand ${h.id}`)}</h1>
          <div class="dim">#${esc(h.id)} · hero <b>${esc(h.hero.seat)}</b> ${h.hero.side} vs ${esc(h.villain.seat)} ${h.villain.side}
          ${h.stakes ? ` · ${h.stakes.sb_cents}c/${h.stakes.bb_cents}c` : ''} · flop pot ${chips(h.start.pot_cents, bb)} · effective ${chips(h.start.stack_cents, bb)}
          ${h.villain.shown ? ` · villain showed <span class="study-combo">${comboHtml(h.villain.shown)}</span>` : ''}</div></div>
        <div class="study-runout"><span class="study-board-label">full runout</span><div class="board-cards study-board" aria-label="Full runout"></div></div>
      </div>
      ${h.transcription_note ? `<div class="pfl-preview-note">Transcription: ${esc(h.transcription_note)}</div>` : ''}`;
    const hc = el.querySelector('.study-hero-cards');
    [h.hero.combo.slice(0, 2), h.hero.combo.slice(2, 4)].forEach(c => hc.appendChild(cardChip(c, 'bcard mini')));
    const bd = el.querySelector('.study-board');
    h.board.forEach(c => bd.appendChild(cardChip(c, 'bcard mini')));
  }

  function renderTimeline() {
    const h = S.hand, bb = h.stakes?.bb_cents;
    const el = $('st-timeline');
    el.innerHTML = '';
    h.timeline.forEach((t, si) => {
      const info = h.streets[si];
      const seg = document.createElement('div');
      seg.className = 'hist-seg' + (t.street === S.street ? ' current' : '');
      const head = document.createElement('div');
      head.className = 'hist-head';
      head.innerHTML = `${t.street} <b>pot ${chips(t.pot_start_cents, bb)}</b>`;
      seg.appendChild(head);
      const cards = document.createElement('div');
      cards.className = 'hist-cards';
      t.board.slice(si ? 2 + si : 0).forEach(c => cards.appendChild(cardChip(c, 'bcard mini')));
      seg.appendChild(cards);
      t.actions.forEach((a, j) => {
        const b = document.createElement('button');
        const dec = (info.decisions || []).find(d => d.node === nodeKey((info.observed_path || []).slice(0, j)));
        b.className = 'hist-chip has-frequency' + (a.who === 'hero' ? ' study-hero-act' : '');
        b.innerHTML = `<span>${esc(a.position)}${a.who === 'hero' ? ' (hero)' : ''} · ${esc(a.label)}</span>` +
          (dec && a.who === 'hero' ? `<span class="hist-frequency">${pct(dec.actual_frequency)}${dec.flag ? ' <span class="study-flag">⚑</span>' : ''}</span>` : '');
        const reachable = info.solve && (info.observed_path || []).length > j;
        b.disabled = !reachable;
        b.title = reachable ? 'Inspect this decision in the saved tree' : (info.unavailable || 'This action is not mapped to a saved node.');
        b.addEventListener('click', async () => {
          if (S.street !== t.street) await selectStreet(t.street);
          if (S.active && S.solve?.street === t.street) goTo(nodeKey(info.observed_path.slice(0, j)));
        });
        seg.appendChild(b);
      });
      el.appendChild(seg);
    });
  }

  function renderNarrative() {
    const h = S.hand;
    $('st-narrative').innerHTML = h.narrative_html
      ? `${h.narrative_html}<div class="study-src">${esc(h.narrative_source)} · copied from the historical report; numbers are the archived TexasSolver/Treys results.</div>`
      : '<p class="dim">No narrative for this hand in the source report.</p>';
  }

  function renderShot() {
    const s = S.hand.screenshot;
    const el = $('st-shot');
    if (!s) { el.innerHTML = '<p class="dim">No screenshot in the snapshot for this hand.</p>'; return; }
    el.innerHTML = `<a href="${esc(s.url)}" target="_blank" rel="noopener" title="Open full size"><img class="study-shot" loading="lazy" src="${esc(s.url)}" alt="Original screenshot of hand ${esc(S.hand.id)}"></a>
      <div class="study-src">${esc(s.original_name)} · ${esc(s.note)} · sha256 ${esc(s.sha256.slice(0, 16))}…</div>`;
  }

  // ------------------------------------------------------------- inspector

  async function selectStreet(street) {
    S.street = street; S.solve = null; S.key = ''; S.cell = null;
    store.cancel('solve');
    renderStreetBar();
    renderTimeline();
    setHash();
    const hand = S.hand;
    const info = hand.streets.find(s => s.street === street);
    if (!info || !info.solve) { showPending(info ? (info.unavailable || 'No saved solve.') : 'No street selected.', street, false); return; }
    // clear the previous street's inspector BEFORE waiting: stale cells,
    // charts or handoff must never sit under the newly selected street
    showPending(`loading the ${street} solve…`, street, true);
    let sol;
    try { sol = await store.latest('solve', urls.solve(S.sid, info.solve)); } catch (e) {
      if (S.active && S.hand === hand && S.street === street) showPending(`the ${street} solve could not be loaded: ${e.message}`, street, false);
      return;
    }
    if (!live(sol)) return;
    // the cache can resolve without a cancel in between: re-check identity
    if (S.hand !== hand || S.street !== street || sol.hand !== S.hid) return;
    S.solve = sol;
    $('st-inspector').classList.remove('loading', 'study-pending');
    renderInspector();
  }

  /** Inspector without a loaded solve (loading, unavailable or failed):
   *  every solve-derived panel is cleared and hidden, and the banner names
   *  the selected hand, street and that street's board. */
  function showPending(msg, street, loading) {
    S.solve = null;
    const ins = $('st-inspector');
    ins.classList.add('study-pending');
    ins.classList.toggle('loading', !!loading);
    const h = S.hand;
    const si = ['flop', 'turn', 'river'].indexOf(street);
    renderSolveBoard(h && si >= 0 ? h.board.slice(0, 3 + si) : [], street);
    ['st-prov', 'st-ribbon', 'st-actions', 'st-legend', 'st-hero', 'st-combos', 'st-buckets', 'st-handoff', 'st-eqnote', 'st-engine', 'st-conv', 'st-mlabel-a', 'st-mlabel-b'].forEach(id => { $(id).innerHTML = ''; });
    ['st-matrix-a', 'st-matrix-b'].forEach(id => clearMatrix($(id)));
    clearCanvas($('st-eqcanvas')); clearCanvas($('st-convcanvas'));
    $('st-nodehead').innerHTML = `<div class="terminal-banner">${esc(`Hand #${S.hid}${street ? ' · ' + street : ''} — ${msg}`)}</div>`;
  }

  function renderSolveBoard(cards, street) {
    const el = $('st-solveboard');
    el.innerHTML = street ? `<span class="study-board-label">${esc(street)} board · ${cards.length} cards</span>` : '';
    const row = document.createElement('div');
    row.className = 'board-cards study-board';
    cards.forEach(c => row.appendChild(cardChip(c, 'bcard mini')));
    el.appendChild(row);
  }

  function renderStreetBar() {
    const el = $('st-streets');
    el.innerHTML = '';
    S.hand.streets.forEach(s => {
      const b = document.createElement('button');
      b.dataset.v = s.street;
      b.className = s.street === S.street ? 'active' : '';
      b.textContent = s.street.toUpperCase() + (s.status === 'provisional_above_target' ? ' △' : '');
      b.disabled = !s.solve;
      b.title = s.solve ? (s.status === 'provisional_above_target' ? 'Saved solve stopped above its accuracy target (provisional)' : 'Saved solve reached its accuracy target') : s.unavailable;
      b.addEventListener('click', () => selectStreet(s.street));
      el.appendChild(b);
    });
  }

  function goTo(key) {
    if (!S.solve || !(key in S.solve.nodes)) return;
    S.key = key;
    S.cell = null;
    renderInspector();
  }

  function node() { return S.solve?.nodes[S.key]; }

  function colorsFor(n) {
    return n && n.type === 'action' ? computeActionColors(n.actions.map(a => ({ kind: a.kind, amount: a.amount_cents || 0 })), n.pot_cents) : [];
  }

  function seatLabel(g) {
    const h = S.hand;
    const who = h.hero.gto_seat === g ? h.hero : h.villain;
    return `${who.seat} · ${sideName(g)}${h.hero.gto_seat === g ? ' · HERO' : ''}`;
  }

  function renderInspector() {
    const sol = S.solve;
    if (!sol) return; // showPending() owns the empty states
    $('st-engine').textContent = `· ${sol.engine.label}`;
    renderSolveBoard(sol.board, sol.street);
    renderProvenance();
    renderRibbon();
    renderNodeHead();
    renderHandoff();
    renderActions();
    renderMatrices();
    renderHeroPanel();
    renderCombos();
    renderBuckets();
    drawEquity(node());
    drawConvergence(sol.convergence);
  }

  function renderProvenance() {
    const sol = S.solve, c = sol.convergence, cfg = sol.config;
    const status = c.status === 'target_reached' ? 'target reached' : c.status === 'provisional_above_target' ? 'PROVISIONAL — stopped above target at the iteration cap' : 'unknown';
    $('st-conv').textContent = c.last ? `exploitability ${c.last.pct.toFixed(3)}% of pot @ iter ${c.last.iteration} · target ${c.target_pct}% · ${status}` : 'no convergence log';
    const roots = sol.roots.map((r, g) => `${sideName(g)} ${r.combos} combos, weight ${r.weight.toFixed(2)}${r.exact_combo_weights ? ', exact per-combo weights' : ''}${r.dropped_by_texassolver ? `; ${r.dropped_by_texassolver} combos ≤ 0.005 were dropped by TexasSolver` : ''}`).join(' · ');
    $('st-prov').innerHTML = `<div class="study-provline"><span class="pill study-pill">${esc(sol.engine.name)} ${esc(sol.engine.commit)} · archived</span>
        <span>${esc(sol.range_model)}</span></div>
      <details class="rep-settings"><summary>Model, sizing and convergence provenance</summary>
        <div class="study-kv"><b>Input ranges</b> ${esc(roots)}</div>
        <div class="study-kv"><b>Pot / stack</b> ${chips(cfg.pot_cents, S.hand.stakes?.bb_cents)} / ${chips(cfg.stack_cents, S.hand.stakes?.bb_cents)}</div>
        <div class="study-kv"><b>Rake</b> ${esc(cfg.rake)} · <b>All-in threshold</b> ${esc(cfg.allin_threshold)} · <b>Raise cap</b> ${esc(cfg.raise_limit)}</div>
        <div class="study-kv"><b>Solver</b> accuracy target ${esc(cfg.accuracy_pct)}% · max ${esc(cfg.max_iteration)} iterations · ${esc(cfg.threads)} threads · isomorphism ${esc(cfg.isomorphism)} · dump rounds ${esc(cfg.dump_rounds)}</div>
        <div class="study-kv"><b>Bet menus (source)</b> <span class="mono">${sol.handoff.source_menus ? sol.handoff.source_menus.map(esc).join(' · ') : '—'}</span></div>
        <div class="study-kv"><b>Convergence</b> ${esc(c.definition)} Summary file reports ${c.summary_pct ?? '—'}%.</div>
        <div class="study-src">${esc(cfg.source)} · outputs/${esc(sol.name)}.json · ${esc(c.source)}</div>
      </details>`;
  }

  function actionChip(n, k, onClick, taken) {
    const b = document.createElement('button');
    const a = n.actions[k];
    b.className = 'hist-chip has-frequency' + (taken ? ' taken' : '');
    const obs = n.observed_action === a.name;
    b.innerHTML = `<span>${obs ? '● ' : ''}${esc(a.label)}</span><span class="hist-frequency">${pct(n.freq[k])}</span>`;
    b.title = `${a.label}: ${pct(n.freq[k])} of ${seatLabel(n.actor)}'s range here${obs ? ' · the action taken in the hand' : ''}. Key ${k + 1}.`;
    b.addEventListener('click', onClick);
    return b;
  }

  function renderRibbon() {
    const el = $('st-ribbon');
    el.innerHTML = '';
    const path = S.key === '' ? [] : S.key.split('/');
    for (let i = 0; i <= path.length; i++) {
      const key = nodeKey(path.slice(0, i));
      const n = S.solve.nodes[key];
      const seg = document.createElement('div');
      seg.className = 'hist-seg' + (i === path.length ? ' current' : '') + (n.on_observed_line ? '' : ' study-offline');
      const head = document.createElement('div');
      head.className = 'hist-head';
      if (n.type === 'action') {
        head.innerHTML = `${esc(seatLabel(n.actor))} <b>${chips(n.pot_cents, S.hand.stakes?.bb_cents)}</b>`;
        seg.appendChild(head);
        n.actions.forEach((a, k) => seg.appendChild(actionChip(n, k, () => goTo(n.children[k]), path[i] === a.name)));
      } else {
        head.innerHTML = `${esc(n.type.replace(/_/g, ' '))} <b>${chips(n.pot_cents, S.hand.stakes?.bb_cents)}</b>`;
        seg.appendChild(head);
      }
      if (i < path.length) seg.addEventListener('click', e => { if (e.target === seg || e.target === head) goTo(key); });
      el.appendChild(seg);
    }
    el.lastChild?.scrollIntoView?.({ block: 'nearest', inline: 'end' });
  }

  function renderNodeHead() {
    const n = node(), bb = S.hand.stakes?.bb_cents;
    const commits = `${sideName(0)} in ${chips(n.commits_cents[0], bb)} / ${sideName(1)} in ${chips(n.commits_cents[1], bb)}`;
    let txt;
    if (n.type === 'action') {
      txt = `<b>${esc(seatLabel(n.actor))}</b> to act · pot ${chips(n.pot_cents, bb)} · ${commits}`;
      if (n.facing) txt += ` · facing ${chips(n.facing.to_call, bb)}: a call needs ${pct(n.facing.required_equity)} showdown equity (pot odds only)`;
    } else {
      txt = `<b>${esc(TYPE_LABEL[n.type] || n.type)}</b> · pot ${chips(n.pot_cents, bb)} · ${commits}`;
    }
    if (n.missing_strategy) txt += ' · <span class="study-flag">some combos lack a saved strategy here</span>';
    const off = n.on_observed_line ? '' : ' · <span class="dim">off the hand\'s actual line</span>';
    $('st-nodehead').innerHTML = `${txt}${off}<span class="study-keys dim">← parent · → follow the hand · ↑↓ sibling · 1–9 action · Home street start · [ ] street</span>`;
  }

  function renderHandoff() {
    const el = $('st-handoff');
    const hs = handoffState(S.solve, S.key);
    el.innerHTML = '';
    const b = document.createElement('button');
    b.className = 'btn primary sm';
    b.textContent = 'OPEN IN GTOPEN SETUP';
    b.disabled = !hs.enabled;
    const note = document.createElement('span');
    note.className = 'dim study-handoff-note';
    note.textContent = hs.enabled
      ? `Stages this ${S.solve.street}'s exact board, pot, stack and both saved ranges in Setup for review. Nothing is built or solved until you press BUILD TREE and SOLVE there.`
      : hs.reason;
    b.addEventListener('click', () => {
      const st = handoffState(S.solve, S.key);
      if (!st.enabled) return;
      onOpenInGTOpen(stagedSpot(S.solve, S.hand), S.solve, S.hand);
    });
    el.append(b, note);
  }

  function renderActions() {
    const n = node(), el = $('st-actions');
    el.innerHTML = '';
    $('st-legend').innerHTML = '';
    if (n.type !== 'action') return;
    const colors = colorsFor(n);
    const tot = n.ranges[n.actor].total;
    const tiles = document.createElement('div');
    tiles.className = 'act-tiles';
    n.actions.forEach((a, k) => {
      const t = document.createElement('button');
      t.className = 'act-tile';
      t.style.background = colors[k];
      t.innerHTML = `<div class="at-label">${n.observed_action === a.name ? '● ' : ''}${esc(a.label)}</div>
        <div class="at-foot"><span class="at-pct">${pct(n.freq[k])}</span><span class="at-combos">${(n.freq[k] * tot).toFixed(1)}<small>combos</small></span></div>`;
      t.title = `Follow ${a.label} (key ${k + 1})`;
      t.addEventListener('click', () => goTo(n.children[k]));
      tiles.appendChild(t);
    });
    el.appendChild(tiles);
    const bar = document.createElement('div');
    bar.className = 'act-sumbar';
    bar.innerHTML = n.freq.map((f, k) => `<i style="width:${(f * 100).toFixed(2)}%;background:${colors[k]}"></i>`).join('');
    el.appendChild(bar);
    $('st-legend').innerHTML = n.actions.map((a, k) => `<span class="key"><i style="background:${colors[k]}"></i>${esc(a.label)}</span>`).join('') +
      `<span class="key"><i style="background:${RANGE_COLOR}"></i>range (not acting)</span>`;
  }

  function clearMatrix(el) {
    el.querySelectorAll('.cell').forEach(c => {
      c.classList.add('empty'); c.classList.remove('study-herocell', 'selected');
      c.querySelector('.bars').innerHTML = ''; c.querySelector('.sub').textContent = ''; c.title = '';
    });
  }

  function clearCanvas(cv) {
    cv.getContext('2d')?.clearRect(0, 0, cv.width, cv.height);
    cv.classList.add('hidden');
  }

  function buildMatrix(el, g) {
    if (!el.dataset.built) {
      el.dataset.built = '1';
      el.innerHTML = '';
      for (let i = 0; i < 13; i++) for (let j = 0; j < 13; j++) {
        const info = cellInfo(i, j);
        const c = document.createElement('div');
        c.className = 'cell';
        c.dataset.label = info.label;
        c.innerHTML = `<div class="bars"></div><div class="tag">${info.label}</div><div class="sub"></div>`;
        el.appendChild(c);
      }
      el.addEventListener('click', e => {
        const c = e.target.closest('.cell');
        if (!c || !S.solve) return;
        S.cell = { label: c.dataset.label, g: +el.dataset.seat };
        renderCombos(); markSelected();
      });
      el.addEventListener('mouseover', e => {
        const c = e.target.closest('.cell');
        if (c && !S.cell && S.solve) renderCombos({ label: c.dataset.label, g: +el.dataset.seat });
      });
    }
    el.dataset.seat = g;
  }

  function renderMatrices() {
    const n = node();
    const hero = S.hand.hero.gto_seat;
    const heroClass = (() => { const c = displayCombo(canon(S.hand.hero.combo)); const r1 = c[0], r2 = c[2]; return r1 === r2 ? r1 + r2 : r1 + r2 + (c[1] === c[3] ? 's' : 'o'); })();
    [['st-matrix-a', 'st-mlabel-a', hero], ['st-matrix-b', 'st-mlabel-b', 1 - hero]].forEach(([mid, lid, g]) => {
      const el = $(mid);
      buildMatrix(el, g);
      const rng = n.ranges[g];
      const acting = n.actor === g;
      const colors = acting ? colorsFor(n) : null;
      $(lid).innerHTML = `${esc(seatLabel(g))}${acting ? ' · <span class="study-acting">acting</span>' : ''} <span class="dim">${rng.total.toFixed(1)} combos reach this node</span>`;
      el.querySelectorAll('.cell').forEach(cell => {
        const label = cell.dataset.label;
        const c = rng.cells[label];
        const legal = S.solve.legal[label] || 1;
        const frac = c ? Math.min(1, c[0] / legal) : 0;
        const bars = cell.querySelector('.bars');
        cell.classList.toggle('empty', !c);
        cell.classList.toggle('study-herocell', g === hero && label === heroClass);
        if (!c) { bars.innerHTML = ''; cell.querySelector('.sub').textContent = ''; return; }
        bars.style.height = `${(frac * 100).toFixed(1)}%`;
        bars.innerHTML = acting
          ? c.slice(1).map((m, k) => `<div style="width:${(m * 100).toFixed(2)}%;background:${colors[k]}"></div>`).join('')
          : `<div style="width:100%;background:${RANGE_COLOR}"></div>`;
        cell.querySelector('.sub').textContent = frac < 0.995 ? Math.round(frac * 100) : '';
        cell.title = `${label}: ${c[0].toFixed(2)} of ${legal} combos reach (${pct(frac, 0)})${acting ? ' · ' + n.actions.map((a, k) => `${a.label} ${pct(c[1 + k])}`).join(', ') : ''}`;
      });
    });
    markSelected();
  }

  function markSelected() {
    ['st-matrix-a', 'st-matrix-b'].forEach(mid => {
      const el = $(mid);
      el.querySelectorAll('.cell').forEach(c => c.classList.toggle('selected', !!S.cell && +el.dataset.seat === S.cell.g && c.dataset.label === S.cell.label));
    });
  }

  function renderHeroPanel() {
    const n = node(), h = S.hand, bb = h.stakes?.bb_cents;
    const hero = h.hero.gto_seat;
    const info = h.streets.find(s => s.street === S.street);
    const dec = (info?.decisions || []).find(d => d.node === S.key);
    const eq = n.hero_equity;
    let html = `<div class="fsec-title">Hero <span class="study-combo">${comboHtml(h.hero.combo)}</span> at this node</div>`;
    if (eq) {
      html += `<div class="summary-row"><span class="lab">reach weight</span><span class="num"><b>${eq.own_reach.toFixed(4)}</b></span></div>`;
    }
    if (n.type === 'action' && n.actor === hero && n.hero_strategy) {
      const colors = colorsFor(n);
      html += `<div class="summary-bar">${n.hero_strategy.map((p, k) => `<i style="display:block;width:${(p * 100).toFixed(2)}%;background:${colors[k]}"></i>`).join('')}</div>`;
      html += n.actions.map((a, k) => `<div class="summary-row"><span class="swatch" style="background:${colors[k]}"></span><span class="lab">${n.observed_action === a.name ? '● ' : ''}${esc(a.label)}</span><span class="num"><b>${pct(n.hero_strategy[k])}</b></span></div>`).join('');
    } else if (n.type === 'action') {
      html += `<div class="dim study-small">${esc(seatLabel(n.actor))} acts here; hero's range is shown without a strategy.</div>`;
    }
    if (dec) {
      html += `<div class="pfl-preview-note${dec.flag ? '' : ' converged'}">Imported summary (${esc(dec.source)}): the hand took <b>${esc(dec.line_action)}</b>, played by this exact combo ${pct(dec.actual_frequency)} of the time; the whole range takes it ${pct(dec.range_action_frequency)}.
        ${dec.flag ? `<br><span class="study-flag">⚑ Review flag:</span> the model prefers ${esc(dec.flag.preferred)} (${pct(dec.flag.preferred_freq)}). A screening flag, not a measured EV loss.` : ''}</div>`;
    }
    if (eq) {
      if (eq.method === 'unavailable') {
        html += `<div class="summary-row"><span class="lab">showdown equity</span><span class="num">Unavailable — ${esc(eq.reason)}</span></div>`;
      } else {
        html += `<div class="summary-stats"><div class="stat"><label>equity</label><div>${pct(eq.equity)}</div></div>
          <div class="stat"><label>win</label><div>${pct(eq.win)}</div></div><div class="stat"><label>tie</label><div>${pct(eq.tie)}</div></div>
          <div class="stat"><label>vs combos</label><div>${eq.opp_combos}</div></div></div>
          <div class="dim study-small">${esc(eq.label)} — Treys evaluator vs ${esc(seatLabel(1 - hero))}'s reach-weighted range here (${eq.opp_weight.toFixed(1)} combos). Showdown equity only: it ignores future betting and is not solver EV.</div>`;
        if (n.facing && n.actor === hero) html += `<div class="summary-row"><span class="lab">needs (pot odds)</span><span class="num"><b>${pct(n.facing.required_equity)}</b> to call ${chips(n.facing.to_call, bb)}</span></div>`;
      }
    }
    $('st-hero').innerHTML = html;
  }

  function renderCombos(sel = S.cell) {
    const el = $('st-combos');
    if (!sel) { el.innerHTML = '<div class="dim study-small">Hover or click a hand class for its combos.</div>'; return; }
    const n = node();
    const board = new Set(S.solve.board);
    const acting = n.actor === sel.g;
    const colors = colorsFor(n);
    const heroKey = canon(S.hand.hero.combo);
    const rows = classCombos(sel.label).map(k => {
      const blocked = board.has(k.slice(0, 2)) || board.has(k.slice(2, 4));
      const w = n.ranges[sel.g].reach[k] || 0;
      const strat = acting ? n.strategy?.[k] : null;
      const bar = strat ? `<span class="fbar">${strat.map((p, i) => `<i style="display:block;width:${(p * 100).toFixed(1)}%;background:${colors[i]}"></i>`).join('')}</span>` : '';
      return `<div class="filter-row${k === heroKey && sel.g === S.hand.hero.gto_seat ? ' sel' : ''}"><span class="fname study-combo">${comboHtml(displayCombo(k))}</span>${bar}
        <span class="fpct">${blocked ? 'blocked by board' : w > 0 ? `reach ${w.toFixed(4)}${strat ? ' · ' + strat.map(p => pct(p, 0)).join(' / ') : ''}` : 'not in range'}</span></div>`;
    }).join('');
    el.innerHTML = `<div class="fsec-title">${esc(sel.label)} · ${esc(seatLabel(sel.g))}${S.cell ? ' <button class="btn ghost sm" id="st-combos-clear">clear</button>' : ''}</div>${rows}`;
    $('st-combos-clear')?.addEventListener('click', () => { S.cell = null; renderCombos(); markSelected(); });
  }

  function renderBuckets() {
    const n = node(), defs = S.solve.bucket_defs;
    const g = S.bucketSeat ?? S.hand.hero.gto_seat;
    const kind = S.bucketKind;
    const b = n.buckets[g][kind];
    const acting = n.actor === g;
    const colors = colorsFor(n);
    const total = Object.values(b).reduce((s, v) => s + v[0], 0);
    const rows = defs[kind].map(d => {
      const v = b[d[0]];
      if (!v) return '';
      const mix = acting ? `<span class="fbar">${v.slice(2).map((p, i) => `<i style="display:block;width:${(p * 100).toFixed(1)}%;background:${colors[i]}"></i>`).join('')}</span>` : '';
      return `<div class="filter-row" title="${esc(d[2] || d[1])}"><span class="fname">${esc(d[1])}</span>${mix}<span class="fpct">${pct(total ? v[0] / total : 0)} · ${v[1]} combos</span></div>`;
    }).join('') || '<div class="dim study-small">No combos reach this node.</div>';
    const seatSeg = [S.hand.hero.gto_seat, 1 - S.hand.hero.gto_seat].map(s => `<button data-seat="${s}" class="${s === g ? 'active' : ''}">${s === S.hand.hero.gto_seat ? 'HERO' : 'VILLAIN'}</button>`).join('');
    const kindSeg = [['group', 'STUDY GROUPS'], ['made', 'MADE HANDS'], ['draw', 'DRAWS']].map(([k, l]) => `<button data-kind="${k}" class="${k === kind ? 'active' : ''}">${l}</button>`).join('');
    $('st-buckets').innerHTML = `<h2>Range composition <span class="dim">${esc(seatLabel(g))} · reach-weighted${acting ? ' · bars = action mix' : ''}</span></h2>
      <div class="study-segrow"><div class="seg">${seatSeg}</div><div class="seg">${kindSeg}</div></div>${rows}
      <div class="dim study-small">Descriptive card categories from the board and hole cards (Treys), not solver output; they do not say whether a hand is a bluff.</div>`;
    $('st-buckets').querySelectorAll('[data-seat]').forEach(x => x.addEventListener('click', () => { S.bucketSeat = +x.dataset.seat; renderBuckets(); }));
    $('st-buckets').querySelectorAll('[data-kind]').forEach(x => x.addEventListener('click', () => { S.bucketKind = x.dataset.kind; renderBuckets(); }));
  }

  // --------------------------------------------------------------- charts

  function canvasCtx(cv) {
    const rect = cv.getBoundingClientRect();
    if (rect.width < 10) return null;
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(rect.width * dpr); cv.height = Math.round(rect.height * dpr);
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, rect.width, rect.height);
    ctx.font = '10px IBM Plex Mono';
    return { ctx, W: rect.width, H: rect.height };
  }

  function drawEquity(n) {
    const cv = $('st-eqcanvas'), note = $('st-eqnote');
    const re = n && n.range_equity;
    const avail = re && re.some(r => r.available);
    cv.classList.toggle('hidden', !avail);
    if (!n) { note.innerHTML = ''; return; }
    if (!avail) {
      note.innerHTML = `<h2>Range equity</h2><div class="pfl-unavailable"><strong>Unavailable at this node</strong><p>${esc((re && re[0]?.reason) || 'No equity data for this node type.')}</p></div>`;
      return;
    }
    const hero = S.hand.hero.gto_seat;
    const lines = [[hero, '#2fc26e'], [1 - hero, '#3d86c6']];
    note.innerHTML = `<h2>Range equity <span class="dim">${esc(re.find(r => r.available).label)}</span></h2>` +
      lines.map(([g, col]) => re[g].available ? `<span class="key study-eqkey"><i style="background:${col}"></i>${esc(seatLabel(g))}: ${pct(re[g].range_equity)}</span>` : `<span class="key dim">${esc(seatLabel(g))}: ${esc(re[g].reason)}</span>`).join(' ');
    const c = canvasCtx(cv);
    if (!c) return;
    const { ctx, W, H } = c;
    const L = 34, B = 18;
    ctx.strokeStyle = '#2e2e2e';
    ctx.fillStyle = '#8a8a8a';
    for (const y of [0, 0.25, 0.5, 0.75, 1]) {
      const py = H - B - y * (H - B - 6);
      ctx.beginPath(); ctx.moveTo(L, py); ctx.lineTo(W - 4, py); ctx.stroke();
      ctx.fillText(`${y * 100}%`, 2, py + 3);
    }
    ctx.fillText('weakest → strongest (share of range)', L, H - 4);
    lines.forEach(([g, col]) => {
      const r = re[g];
      if (!r.available) return;
      const tot = r.curve.reduce((s, x) => s + x[1], 0);
      let acc = 0;
      ctx.strokeStyle = col; ctx.lineWidth = 2; ctx.beginPath();
      r.curve.forEach(([e, w], i) => {
        const x = L + (acc + w / 2) / tot * (W - L - 4);
        const y = H - B - e * (H - B - 6);
        acc += w;
        i ? ctx.lineTo(x, y) : ctx.moveTo(x, y);
      });
      ctx.stroke(); ctx.lineWidth = 1;
    });
  }

  function drawConvergence(conv) {
    const cv = $('st-convcanvas');
    cv.classList.toggle('hidden', !conv || conv.series.length < 2);
    if (!conv || conv.series.length < 2) return;
    const c = canvasCtx(cv);
    if (!c) return;
    const { ctx, W, H } = c;
    const ys = conv.series.map(s => Math.max(s.pct, 1e-3));
    const yMax = Math.max(...ys), yMin = Math.min(...ys, conv.target_pct / 2);
    const xMax = Math.max(...conv.series.map(s => s.iteration));
    const lY = v => H - 14 - (Math.log10(v) - Math.log10(yMin)) / (Math.log10(yMax) - Math.log10(yMin) + 1e-12) * (H - 24);
    const lX = v => 40 + v / xMax * (W - 50);
    ctx.fillStyle = '#8a8a8a';
    ctx.fillText('archived TexasSolver convergence (% of pot, log)', 40, 10);
    ctx.strokeStyle = '#3d86c6'; ctx.setLineDash([5, 4]);
    ctx.beginPath(); ctx.moveTo(40, lY(conv.target_pct)); ctx.lineTo(W - 10, lY(conv.target_pct)); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillText(`${conv.target_pct}%`, 2, lY(conv.target_pct) + 3);
    ctx.strokeStyle = '#2fc26e'; ctx.lineWidth = 2; ctx.beginPath();
    conv.series.forEach((s, i) => { const x = lX(s.iteration), y = lY(Math.max(s.pct, 1e-3)); i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke(); ctx.lineWidth = 1;
    ctx.fillText(`iter ${xMax}`, W - 60, H - 2);
  }

  // ------------------------------------------------------------ keyboard

  $('st-inspector').addEventListener('keydown', e => {
    if (!S.solve || e.altKey || e.ctrlKey || e.metaKey || e.target.closest('input, select, textarea')) return;
    const n = node();
    let handled = true;
    if (e.key === 'ArrowLeft') { const p = parentKey(S.key); if (p != null) goTo(p); }
    else if (e.key === 'ArrowRight') {
      if (n.type === 'action') goTo(n.children[Math.max(0, n.actions.findIndex(a => a.name === n.observed_action))]);
    } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      const p = parentKey(S.key);
      if (p != null) {
        const par = S.solve.nodes[p];
        const i = par.children.indexOf(S.key);
        const j = (i + (e.key === 'ArrowDown' ? 1 : -1) + par.children.length) % par.children.length;
        goTo(par.children[j]);
      }
    } else if (/^[1-9]$/.test(e.key) && n.type === 'action' && n.children[+e.key - 1]) goTo(n.children[+e.key - 1]);
    else if (e.key === 'Home') goTo('');
    else if (e.key === '[' || e.key === ']') {
      const solved = S.hand.streets.filter(s => s.solve).map(s => s.street);
      const i = solved.indexOf(S.street) + (e.key === ']' ? 1 : -1);
      if (solved[i]) selectStreet(solved[i]);
    } else handled = false;
    if (handled) e.preventDefault();
  });
  window.addEventListener('resize', () => { if (S.solve && $('view-study').classList.contains('active')) { drawEquity(node()); drawConvergence(S.solve.convergence); } });

  return {
    open,
    suspend,
    redraw: () => { if (S.solve) { drawEquity(node()); drawConvergence(S.solve.convergence); } },
    state: S,
  };
}
