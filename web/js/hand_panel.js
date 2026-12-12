// Study Lab: the hand side panel (opens from the right when a hand row is
// clicked) and the hand replayer dialog. The table lives in hand_lab.js; the
// pure logic (action text, replay steps, seat layout) in hand_lab_data.js.

import { req } from './api.js';
import { cardChip, facedownChip } from './cards.js';
import {
  esc, actionText, bbShort, fmtBb, sortCards, cardText, POSITION_ORDER, COLOUR_HEX,
  replaySteps, replayStart, seatSlots, STREET_NAMES,
} from './hand_lab_data.js';

const tile = (c, cls = 'bcard mini') => cardChip(c, cls).outerHTML;
const tiles = (cs, cls) => (cs || []).map(c => tile(c, cls)).join('');
const down = (cls = 'bcard mini') => facedownChip(cls).outerHTML;
const stackBb = (c, bb) => `${+(c / bb).toFixed(1)} BB`;
const STUDY_MSG = 'Study this spot is not supported yet. It needs a default preflop range for every position, and most hands are multiway.';
/** The GTOpen address that studies this hand, or null while unsupported. It
 *  opens in a new browser tab so the Study Lab stays where it was. */
const studyUrl = () => null;

export function tagSwatch(row, attrs = '') {
  const note = row.note ? `<i class="lab-tag-dot"></i>` : '';
  const tip = row.note ? esc(row.note.length > 200 ? row.note.slice(0, 199) + '…' : row.note) : (row.tag ? `${row.tag} tag. Click to edit` : 'No tag. Click to add a tag or note');
  const style = row.tag ? ` style="background:${COLOUR_HEX[row.tag]};border-color:${COLOUR_HEX[row.tag]}"` : '';
  return `<button type="button" class="lab-tag${row.tag ? ' on' : ''}"${style} ${attrs} aria-label="Tag and note" data-tip="${tip}">${note}</button>`;
}

/**
 * The side panel. `onNote(id)` opens the NOTE BOX, `onStep(delta)` loads the
 * previous / next hand, `onClose()` gives focus back to the table.
 */
export function initHandPanel({ toast, onNote, onStep, canStep, onClose }) {
  const aside = document.getElementById('lab-hand');
  const cache = new Map();
  let row = null, detail = null, error = null, token = 0, noteOpen = false;
  const replay = initReplayer();

  async function open(r) {
    const same = row?.id === r.id;
    row = r;
    if (!same) { detail = cache.get(r.id) || null; error = null; noteOpen = false; }
    aside.classList.add('open');
    aside.setAttribute('aria-hidden', 'false');
    document.body.classList.add('lab-hand-open');
    render();
    if (!aside.contains(document.activeElement)) aside.focus({ preventScroll: true });
    if (!detail) load();
  }

  async function load() {
    const t = ++token, id = row.id;
    error = null;
    render();
    try {
      const d = await req('GET', `/api/hands/${encodeURIComponent(id)}`);
      cache.set(id, d);
      if (t !== token || row?.id !== id) return;
      detail = d;
    } catch (e) {
      if (t !== token) return;
      error = e.message;
    }
    render();
  }

  function close() {
    if (!row) return;
    const id = row.id;
    row = null; detail = null; token++;
    aside.classList.remove('open');
    aside.setAttribute('aria-hidden', 'true');
    document.body.classList.remove('lab-hand-open');
    replay.close();
    onClose?.(id);
  }

  function render() {
    if (!row) return;
    const r = row, bb = r.bb_cents;
    const head = `
      <div class="lh-bar">
        <button type="button" class="btn xs ghost" data-lh="prev" aria-label="Previous hand" data-tip="Previous hand" ${canStep(-1) ? '' : 'disabled'}>‹</button>
        <button type="button" class="btn xs ghost" data-lh="next" aria-label="Next hand" data-tip="Next hand" ${canStep(1) ? '' : 'disabled'}>›</button>
        <span class="lh-id mono">${esc(r.hand_id)}</span>
        <button type="button" class="btn xs ghost" data-lh="close" aria-label="Close" data-tip="Close (Esc)">✕</button>
      </div>
      <div class="lh-head">
        <div class="lh-cards">${tagSwatch(r, 'data-lh="note"')}<span class="lh-tiles">${tiles(sortCards(r.hero_cards))}</span><span class="lh-tiles lh-board">${tiles(String(r.board || '').split(' ').filter(Boolean))}</span></div>
        <div class="lh-btns">
          <button type="button" class="btn" data-lh="replay" data-tip="Replay this hand step by step" ${detail ? '' : 'disabled'}>▶ REPLAY HAND</button>
          <button type="button" class="btn" data-lh="study" data-tip="Send this hand to the solver">🎓 STUDY THIS SPOT</button>
        </div>
        ${r.note ? `<div class="lh-note${noteOpen ? ' open' : ''}">${esc(r.note)}</div>${r.note.length > 160 || r.note.split('\n').length > 3 ? `<button type="button" class="lh-more" data-lh="more">${noteOpen ? 'less' : 'more'}</button>` : ''}` : ''}
      </div>`;
    let body;
    if (error) body = `<div class="lh-block"><p class="lab-err">Could not load this hand: ${esc(error)}</p><button type="button" class="btn sm" data-lh="retry">RETRY</button></div>`;
    else if (!detail) body = `<div class="lh-block dim">Loading…</div>`;
    else body = detailHtml(detail, bb);
    aside.innerHTML = head + `<div class="lh-scroll">${body}</div>`;
  }

  aside.addEventListener('click', e => {
    const b = e.target.closest('[data-lh]');
    if (!b || !row) return;
    const what = b.dataset.lh;
    if (what === 'close') close();
    else if (what === 'prev') onStep(-1);
    else if (what === 'next') onStep(1);
    else if (what === 'note') onNote(row.id);
    else if (what === 'retry') load();
    else if (what === 'more') { noteOpen = !noteOpen; render(); }
    else if (what === 'study') {
      const url = studyUrl(row, detail);
      if (url) window.open(url, '_blank', 'noopener');
      else toast(STUDY_MSG);
    }
    else if (what === 'replay' && detail) replay.open(detail, b);
  });
  aside.addEventListener('keydown', e => {
    if (e.key === 'Escape') { e.preventDefault(); close(); }
  });

  return {
    open,
    close,
    isOpen: () => !!row,
    id: () => row?.id ?? null,
    /** The row changed (tag or note saved): repaint with the new values. */
    update(r) { if (row && r && r.id === row.id) { row = r; if (detail) { detail = { ...detail, tag: r.tag, note: r.note }; cache.set(r.id, detail); } render(); } },
    /** Forget cached details (hands were re-uploaded or deleted). */
    forget(ids) { (ids || [...cache.keys()]).forEach(id => cache.delete(id)); },
  };
}

function detailHtml(d, bb) {
  const players = [...d.players].sort((a, b) => POSITION_ORDER.indexOf(a.position) - POSITION_ORDER.indexOf(b.position));
  const bySeat = Object.fromEntries(d.players.map(p => [p.seat, p]));
  const hero = d.players.find(p => p.is_hero);
  const cls = p => p.is_hero ? 'hero' : p.in_at_end ? 'live' : '';
  const info = `
    <div class="lh-block">
      <h3 class="lh-title">${esc(d.stakes.replace('/', ' / '))} (NL Hold'em) Cash</h3>
      <div class="lh-sub">${d.players.length} players, ${esc(d.played_at.slice(0, 16))} <span class="mono faint">${esc(d.hand_id)}</span></div>
      <div class="lh-grid">${players.map(p => `<span class="${cls(p)}">${esc(p.position)}</span><span class="mono ${cls(p)}">${stackBb(p.stack_cents, bb)}</span><span class="${cls(p)} lh-name">${esc(p.name)}</span>`).join('')}</div>
    </div>`;
  const streets = d.streets.map((s, k) => {
    const right = k === 0 ? tiles(sortCards(hero.cards)) : tiles(s.cards);
    const rows = s.actions.map(a => {
      const p = bySeat[a.seat], h = p.is_hero ? ' hero' : '';
      return `<span class="${h}">${esc(p.position)}</span><span class="${h}">${esc(actionText(a, bb))}</span>`;
    });
    if (k === 0 && d.cash_drop_cents) rows.unshift(`<span class="dim lh-wide">Cash Drop ${bbShort(d.cash_drop_cents, bb)} BB added to the pot</span>`);
    if (!s.actions.length && k > 0) rows.push(`<span class="dim lh-wide">No betting: all-in</span>`);
    for (const u of s.uncalled || []) rows.push(`<span class="dim lh-wide">Uncalled ${bbShort(u.amount_cents, bb)} BB returned to ${esc(bySeat[u.seat].position)}</span>`);
    return `<div class="lh-block">
      <div class="lh-street"><h3>${s.street.toUpperCase()}</h3><span class="lh-tiles">${right}</span></div>
      <div class="lh-sub">${s.players_start} players, ${bbShort(s.pot_start_cents, bb)} BB</div>
      <div class="lh-acts">${rows.join('')}</div></div>`;
  }).join('');
  const anyShown = d.showdown.some(x => x.shown);
  const net = d.hero.net_cents;
  const sd = [`<span class="hero">${esc(hero.position)}</span><span class="mono ${net > 0 ? 'pos' : net < 0 ? 'neg' : 'dim'}">${fmtBb(net, bb, true)} BB</span><span class="lh-tiles">${tiles(sortCards(hero.cards))}</span>`];
  for (const x of d.showdown.filter(x => x.seat !== hero.seat)) {
    const p = bySeat[x.seat];
    const shown = x.shown && x.cards ? `<span class="lh-tiles">${tiles(sortCards(x.cards))}</span>` : `<span class="dim">${x.shown ? 'shown' : x.collected_cents ? 'no show' : 'mucked'}</span>`;
    sd.push(`<span>${esc(p.position)}</span><span class="mono">${x.collected_cents ? `+${bbShort(x.collected_cents, bb)} BB collected` : ''}</span>${shown}`);
  }
  // run it twice / three times: every board and who took that run
  const runs = (d.runs || []).map((r, k) => `<div class="lh-run"><span class="dim">Run ${k + 1}</span><span class="lh-tiles">${tiles(r.board)}</span><span class="mono">${r.collected.map(w => `${esc(bySeat[w.seat]?.position || '')} +${bbShort(w.collected_cents, bb)}`).join(', ')}</span></div>`).join('');
  const extra = [];
  if (d.hero.allin) extra.push(`All-in EV: ${fmtBb(d.hero.allin_ev_cents, bb, true)} BB${d.hero.allin_equity != null ? ` (equity ${(d.hero.allin_equity * 100).toFixed(1)}%)` : ''}`);
  for (const c of d.cashout.filter(c => c.seat === hero.seat && c.amount_cents)) {
    extra.push(c.kind === 'risk_paid' ? `EV Cashout: Hero paid $${(c.amount_cents / 100).toFixed(2)} cashout risk` : `EV Cashout: Hero received $${(c.amount_cents / 100).toFixed(2)}`);
  }
  const showdown = `<div class="lh-block">
    <div class="lh-street"><h3>${anyShown ? 'Showdown' : 'Result'}</h3></div>
    <div class="lh-sd">${sd.join('')}</div>
    ${runs}
    ${extra.map(t => `<div class="lh-sub">${esc(t)}</div>`).join('')}</div>`;
  return info + streets + showdown;
}

// ---------------------------------------------------------------------------
// Replayer
// ---------------------------------------------------------------------------

function initReplayer() {
  const dlg = document.getElementById('lab-replay');
  let d = null, steps = [], cur = 0, back = null;

  function open(detail, returnTo) {
    d = detail;
    back = returnTo;
    steps = replaySteps(d);
    cur = replayStart(d, steps);
    build();
    paint();
    if (!dlg.open) dlg.showModal();
    dlg.querySelector('.lr-next')?.focus();
  }
  function close() { if (dlg.open) dlg.close(); }
  dlg.addEventListener('close', () => { back?.focus?.(); });

  function build() {
    const bb = d.bb_cents;
    const dealt = new Set(d.streets.map(s => s.street));
    const chips = steps.map((s, i) => {
      if (s.kind === 'action') {
        const p = d.players.find(x => x.seat === s.actor);
        return `<button type="button" class="lr-chip${p.is_hero ? ' hero' : ''}" data-step="${i}"><span class="mono">${esc(p.position)} ${+(s.stack_before_cents / bb).toFixed(1)}</span><b>${esc(actionText(s.action, bb))}</b></button>`;
      }
      if (s.kind === 'deal') return `<button type="button" class="lr-chip deal" data-step="${i}"><span class="mono">${s.street.toUpperCase()} ${bbShort(s.pot_cents, bb)}</span><span class="lr-micro">${tiles(s.cards, 'bcard micro')}</span></button>`;
      if (s.kind === 'uncalled') return `<button type="button" class="lr-chip dimchip" data-step="${i}"><span class="mono">UNCALLED</span><b>${bbShort(steps[i - 1].players.find(p => p.seat === s.actor).bet_cents - s.players.find(p => p.seat === s.actor).bet_cents, bb)}</b></button>`;
      if (s.kind === 'showdown') return `<button type="button" class="lr-chip deal" data-step="${i}"><span class="mono">SHOWDOWN</span><b>${bbShort(d.pot_cents, bb)}</b></button>`;
      return `<button type="button" class="lr-chip dimchip" data-step="${i}"><span class="mono">START</span><b>${bbShort(s.pot_cents, bb)}</b></button>`;
    }).join('');
    dlg.innerHTML = `
      <div class="lr-top">
        <button type="button" class="btn xs ghost lr-close" aria-label="Close replayer" data-tip="Close (Esc)">✕</button>
        <div class="seg lr-streets" role="group" aria-label="Street">${STREET_NAMES.map((n, k) => `<button type="button" data-street="${n}" ${dealt.has(n) ? '' : 'disabled'} data-tip="Jump to the ${n} (key ${k + 1})">${n.toUpperCase()}</button>`).join('')}</div>
        <span class="lr-eff mono dim">Effective ${+(d.eff_stack_cents / bb).toFixed(1)} bb</span>
      </div>
      <div class="lr-ribbonwrap">
        <button type="button" class="btn xs ghost" data-scroll="-1" aria-label="Scroll left">‹</button>
        <div class="lr-ribbon">${chips}</div>
        <button type="button" class="btn xs ghost" data-scroll="1" aria-label="Scroll right">›</button>
      </div>
      <div class="lr-table"><div class="lr-oval"></div><div class="lr-layer"></div></div>
      <div class="lr-controls">
        <button type="button" class="btn lr-step lr-prev" aria-label="Previous step" data-tip="Previous step (←)">‹</button>
        <div class="lr-desc"></div>
        <button type="button" class="btn lr-step lr-next" aria-label="Next step" data-tip="Next step (→)">›</button>
      </div>`;
  }

  function paint() {
    const s = steps[cur], bb = d.bb_cents;
    const ps = [...d.players].sort((a, b) => a.seat - b.seat);
    const heroIdx = ps.findIndex(p => p.is_hero);
    const slots = seatSlots(ps.length, heroIdx);
    const next = steps[cur + 1]?.kind === 'action' ? steps[cur + 1].actor : null;
    const btnSeat = d.button_seat;
    const out = [];
    ps.forEach((p, i) => {
      const st = s.players[i], sl = slots[i];
      const dx = sl.left - 50, dy = sl.top - 50;
      const cls = ['lr-seat', p.is_hero && 'hero', st.folded && 'folded', next === p.seat && 'next'].filter(Boolean).join(' ');
      out.push(`<div class="${cls}" style="left:${sl.left}%;top:${sl.top}%"><b>${esc(p.position)}</b><span class="mono">${+(st.stack_cents / bb).toFixed(1)}</span></div>`);
      if (!st.folded) {
        // beside the seat, on the side away from the centre (right for the middle column)
        const cards = st.cards ? tiles(p.is_hero ? sortCards(st.cards) : st.cards) : down() + down();
        out.push(`<div class="lr-cards ${dx < -1 ? 'left' : 'right'}" style="left:${sl.left}%;top:${sl.top}%">${cards}</div>`);
      }
      const bx = 50 + dx * 0.6, by = 50 + dy * 0.6;
      if (st.bet_cents > 0) {
        const act = lastAction(steps, cur, p.seat);
        const colour = act === 'call' ? 'var(--c-call)' : act === 'blind' ? 'var(--blue)' : 'var(--c-range)';
        out.push(`<div class="lr-bet" style="left:${bx}%;top:${by}%"><i style="background:${colour}"></i><span class="mono">${bbShort(st.bet_cents, bb)}</span></div>`);
      }
      if (st.won_cents > 0) out.push(`<div class="lr-bet won" style="left:${bx}%;top:${by}%"><span class="mono">+${bbShort(st.won_cents, bb)}</span></div>`);
      if (p.seat === btnSeat) out.push(`<div class="lr-dealer" style="left:${50 + dx * 0.8 + (dy > 0 ? 4 : -4)}%;top:${50 + dy * 0.8}%">D</div>`);
    });
    const potNow = s.kind === 'showdown' ? d.pot_cents : s.pot_cents;
    out.push(`<div class="lr-center">
      ${s.kind === 'showdown' && d.runs?.length ? d.runs.map(r => `<div class="lr-board">${tiles(r.board)}</div>`).join('') : `<div class="lr-board">${tiles(s.board)}</div>`}
      <div class="lr-pot mono">${bbShort(potNow, bb)} bb</div>
      <div class="lr-potbefore mono dim">${s.kind === 'showdown' ? `rake and fees ${bbShort(s.fees_cents, bb)} bb` : bbShort(s.pot_before_street_cents, bb) + ' bb'}</div></div>`);
    dlg.querySelector('.lr-layer').innerHTML = out.join('');
    const hero = d.players.find(p => p.is_hero);
    const desc = dlg.querySelector('.lr-desc');
    desc.textContent = s.label;
    desc.classList.toggle('hero', s.actor === hero.seat);
    dlg.querySelectorAll('.lr-streets button').forEach(b => b.classList.toggle('current', b.dataset.street === s.street));
    dlg.querySelectorAll('.lr-chip').forEach(c => c.classList.toggle('current', +c.dataset.step === cur));
    dlg.querySelector('.lr-prev').disabled = cur === 0;
    dlg.querySelector('.lr-next').disabled = cur === steps.length - 1;
    dlg.querySelector(`.lr-chip[data-step="${cur}"]`)?.scrollIntoView({ inline: 'center', block: 'nearest' });
  }

  const go = i => { cur = Math.max(0, Math.min(steps.length - 1, i)); paint(); };
  const goStreet = name => { const i = steps.findIndex(s => s.street === name); if (i >= 0) go(i); };

  dlg.addEventListener('click', e => {
    if (e.target === dlg) { close(); return; }
    const t = e.target.closest('button');
    if (!t || t.disabled) return;
    if (t.classList.contains('lr-close')) close();
    else if (t.classList.contains('lr-prev')) go(cur - 1);
    else if (t.classList.contains('lr-next')) go(cur + 1);
    else if (t.dataset.step) go(+t.dataset.step);
    else if (t.dataset.street) goStreet(t.dataset.street);
    else if (t.dataset.scroll) dlg.querySelector('.lr-ribbon').scrollBy({ left: +t.dataset.scroll * 300, behavior: 'smooth' });
  });
  // on the document: a step button that turns disabled drops the focus out of the dialog
  document.addEventListener('keydown', e => {
    if (!dlg.open || e.target.closest?.('input, textarea, select')) return;
    const k = e.key;
    if (k === 'ArrowLeft') go(cur - 1);
    else if (k === 'ArrowRight') go(cur + 1);
    else if (k === 'Home') go(0);
    else if (k === 'End') go(steps.length - 1);
    else if (/^[1-4]$/.test(k)) goStreet(STREET_NAMES[+k - 1]);
    else return;
    e.preventDefault();
  });
  return { open, close };
}

/** The kind of the seat's last money action on this street, up to step `cur`. */
function lastAction(steps, cur, seat) {
  const street = steps[cur].street;
  for (let i = cur; i >= 0 && steps[i].street === street; i--) {
    const s = steps[i];
    if (s.kind === 'action' && s.actor === seat && s.action.amount_cents) return s.action.kind;
    if (s.kind === 'deal') break;
  }
  return 'blind';
}
