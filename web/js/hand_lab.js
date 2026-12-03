// Study Lab: the hand tracker. Three tabs in a side rail: HANDS (a sortable,
// filterable table of every imported hand), RESULTS (the winnings chart) and
// UPLOADS (GGPoker files in, the list of uploaded sessions). The server
// parses and stores the hands (crates/server/src/hands); the page fetches
// the rows once and sorts, filters, pages and charts them here. Pure logic
// lives in hand_lab_data.js, the side panel and replayer in hand_panel.js.

import { req } from './api.js';
import { initHandPanel, tagSwatch } from './hand_panel.js';
import {
  COLOURS, COLOUR_HEX, POT_TYPES, POSITION_ORDER, PAGE_SIZE, COLUMNS, SESSION_COLUMNS,
  esc, fmtBb, sortCards, cardsHtml, actionString, filterHands, sortHands, firstDir,
  sortSessions, sessionFirstDir, dayRange, fmtUnix, quickRange, page, pageCount, pageOf, pagerItems,
  headerState, rangeIds, stepHand, noteInitial, noteBody, resultSeries, resultStats, handSummary,
} from './hand_lab_data.js';

const $ = id => document.getElementById(id);
const UPLOADER_KEY = 'gtopen.lab.uploader';
const DATES_KEY = 'gtopen.lab.dates';
const BATCH_BYTES = 32 * 1024 * 1024;
const TABS = ['hands', 'results', 'uploads'];
const store = {
  get: (s, k) => { try { return s.getItem(k); } catch { return null; } },
  set: (s, k, v) => { try { v ? s.setItem(k, v) : s.removeItem(k); } catch { /* storage off */ } },
};
const plainError = e => String(e?.message || e).replace(/^\d+ — /, '');
const money = c => `$${(c / 100).toFixed(2)}`;
const plural = (n, w) => `${n.toLocaleString()} ${w}${n === 1 ? '' : 's'}`;

export function initHandLab({ toast }) {
  const main = $('lab-main');
  const rail = document.querySelector('.lab-rail');
  const dates = (() => { try { return JSON.parse(store.get(sessionStorage, DATES_KEY)) || {}; } catch { return {}; } })();
  const S = {
    loaded: false, missing: false,
    rows: [], byId: new Map(), sessions: [], uploaders: [], names: {},
    tab: 'hands',
    filter: { from: dates.from || '', to: dates.to || '', uploader: store.get(localStorage, UPLOADER_KEY) || '', position: '', potType: '', tag: '', session: '' },
    sort: { key: 'date', dir: -1 }, page: 1, selected: new Set(), lastClick: null,
    sSort: { key: 'day', dir: -1 }, sSelected: new Set(), sLastClick: null,
    flash: null,
  };

  const panel = initHandPanel({
    toast,
    onNote: id => openNote([id]),
    onStep: delta => stepPanel(delta),
    canStep: delta => !!stepHand(orderIds(), panel.id(), delta),
    onClose: id => { renderBody(); main.querySelector(`tr[data-id="${CSS.escape(id)}"]`)?.focus(); },
  });

  // ------------------------------------------------------------------ data

  async function load() {
    try {
      const [h, s, u] = await Promise.all([req('GET', '/api/hands'), req('GET', '/api/hands/sessions'), req('GET', '/api/hands/uploaders')]);
      S.rows = h.hands || [];
      S.sessions = s.sessions || [];
      S.uploaders = u.uploaders || [];
      S.missing = false;
    } catch (e) {
      if (e.status !== 404 && e.status !== 405) throw e;
      S.missing = true;
      S.rows = []; S.sessions = []; S.uploaders = [];
    }
    S.byId = new Map(S.rows.map(r => [r.id, r]));
    S.names = Object.fromEntries(S.uploaders.map(u => [u.id, u.name]));
    if (S.filter.uploader && !S.names[S.filter.uploader]) S.filter.uploader = '';
    if (S.filter.session && !S.sessions.some(s => s.key === S.filter.session)) S.filter.session = '';
    for (const id of [...S.selected]) if (!S.byId.has(id)) S.selected.delete(id);
    for (const k of [...S.sSelected]) if (!S.sessions.some(s => s.key === k)) S.sSelected.delete(k);
    if (panel.isOpen() && !S.byId.has(panel.id())) panel.close();
    S.loaded = true;
  }

  async function refresh() {
    panel.forget();
    await load();
    renderTab();
  }

  const filtered = () => filterHands(S.rows, S.filter);
  const sorted = () => sortHands(filtered(), S.sort.key, S.sort.dir, S.names);
  const orderIds = () => sorted().map(r => r.id);

  function setFilter(k, v) {
    S.filter[k] = v;
    S.page = 1;
    if (k === 'uploader') store.set(localStorage, UPLOADER_KEY, v);
    if (k === 'from' || k === 'to') store.set(sessionStorage, DATES_KEY, JSON.stringify({ from: S.filter.from, to: S.filter.to }));
    if (k === 'session') { renderTab(); return; }
    syncControls();
    renderBody();
  }

  // ------------------------------------------------------------- tabs

  function setTab(tab) {
    if (tab !== 'hands') panel.close();
    S.tab = tab;
    const hash = `#study/${tab}`;
    if (location.hash !== hash) history.replaceState(null, '', location.pathname + location.search + hash);
    rail.querySelectorAll('[data-lab-tab]').forEach(b => {
      const on = b.dataset.labTab === tab;
      b.classList.toggle('active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    renderTab();
  }

  const opt = (v, label, cur) => `<option value="${esc(v)}"${v === cur ? ' selected' : ''}>${esc(label)}</option>`;
  const uploaderSelect = () => `<label class="lab-f">Uploader <select data-f="uploader">${opt('', 'All', S.filter.uploader)}${S.uploaders.map(u => opt(u.id, u.name, S.filter.uploader)).join('')}</select></label>`;
  function datesHtml() {
    const f = S.filter;
    return `<div class="lab-dates">
      <label class="lab-f">From <input type="date" data-f="from" value="${esc(f.from)}"></label>
      <label class="lab-f">To <input type="date" data-f="to" value="${esc(f.to)}"></label>
      <div class="seg" role="group" aria-label="Quick dates">${[['all', 'All'], ['today', 'Today'], ['7d', '7d'], ['30d', '30d']].map(([k, l]) => `<button type="button" data-quick="${k}">${l}</button>`).join('')}</div>
    </div>`;
  }
  function filterRowHtml() {
    const f = S.filter;
    const seen = new Set(S.rows.map(r => r.position));
    const positions = [...new Set(['UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB', ...seen])]
      .sort((a, b) => (POSITION_ORDER.indexOf(a) + 1 || 99) - (POSITION_ORDER.indexOf(b) + 1 || 99));
    const sess = f.session && S.sessions.find(s => s.key === f.session);
    return `<div class="lab-filters">
      ${uploaderSelect()}
      <label class="lab-f">Position <select data-f="position">${opt('', 'All', f.position)}${positions.map(p => opt(p, p, f.position)).join('')}</select></label>
      <label class="lab-f">Pot type <select data-f="potType">${opt('', 'All', f.potType)}${POT_TYPES.map(p => opt(p, p, f.potType)).join('')}</select></label>
      <label class="lab-f">Tag <select data-f="tag">${opt('', 'All', f.tag)}${opt('none', 'Untagged', f.tag)}${COLOURS.map(c => opt(c, c[0].toUpperCase() + c.slice(1), f.tag)).join('')}</select></label>
      ${sess ? `<span class="lab-chip">File: ${esc(sess.filename)} · ${esc(S.names[sess.uploader] || sess.uploader)}<button type="button" data-chip-clear aria-label="Remove the file filter" data-tip="Show hands from every file">✕</button></span>` : ''}
    </div>`;
  }
  /** Filter controls show the state after a quick-date click or a reload. */
  function syncControls() {
    main.querySelectorAll('[data-f]').forEach(el => { if (el.value !== (S.filter[el.dataset.f] || '')) el.value = S.filter[el.dataset.f] || ''; });
  }

  function renderTab() {
    if (!S.loaded) { main.innerHTML = `<div class="lab-empty">Loading…</div>`; return; }
    if (S.missing) {
      main.innerHTML = `<div class="lab-empty"><h2>Study Lab</h2><p>Restart GTOpen to use the Study Lab.</p></div>`;
      return;
    }
    if (S.tab === 'hands') {
      main.innerHTML = `
        <div class="lab-head"><div class="lab-titles"><h1>Hands</h1><span id="lab-count" class="dim"></span></div>${datesHtml()}</div>
        ${filterRowHtml()}
        <div id="lab-body"></div>`;
    } else if (S.tab === 'results') {
      main.innerHTML = `
        <div class="lab-head"><div class="lab-titles"><h1>Results</h1></div>${datesHtml()}</div>
        ${filterRowHtml()}
        <div id="lab-body"></div>`;
    } else {
      main.innerHTML = `
        <div class="lab-head"><div class="lab-titles"><h1>Uploads</h1><span id="lab-count" class="dim"></span></div>
          <div class="lab-dates">${uploaderSelect()}<button type="button" class="btn primary" data-upload-open>UPLOAD</button></div></div>
        <div id="lab-body"></div>`;
    }
    renderBody();
  }

  function renderBody() {
    const body = $('lab-body');
    if (!body) return;
    if (S.tab === 'hands') renderHands(body);
    else if (S.tab === 'results') renderResults(body);
    else renderUploads(body);
  }

  // ------------------------------------------------------------- hands

  const sortHead = (col, sort, extra = '') => {
    const on = sort.key === col.key;
    const arrow = on ? (sort.dir === 1 ? '↑' : '↓') : '↕';
    const aria = on ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none';
    return `<th aria-sort="${aria}" class="${extra}"><button type="button" data-sort="${col.key}" data-tip="Sort by ${esc(col.label.toLowerCase())}">${esc(col.label)}<span class="lab-arrow" aria-hidden="true">${arrow}</span></button></th>`;
  };

  function cell(key, r) {
    const bb = r.bb_cents;
    switch (key) {
      case 'tag': return `<td class="lab-tagc">${tagSwatch(r, `data-tag-id="${esc(r.id)}"`)}</td>`;
      case 'date': return `<td class="mono" data-tip="${esc(r.played_at)}">${esc(r.played_at.slice(0, 16))}</td>`;
      case 'site': return `<td>${esc(r.site)}</td>`;
      case 'position': return `<td>${esc(r.position)}</td>`;
      case 'hand': return `<td class="lab-cards">${cardsHtml(sortCards(r.hero_cards))}</td>`;
      case 'board': return `<td class="lab-cards">${cardsHtml(r.board)}</td>`;
      case 'pot_type': return `<td>${esc(r.pot_type)}</td>`;
      case 'preflop': case 'flop': case 'turn': case 'river': {
        const t = actionString(r, ['preflop', 'flop', 'turn', 'river'].indexOf(key));
        return `<td class="mono${t === '—' ? ' dim' : ''}"${t === '—' ? ' data-tip="No betting: all-in run-out"' : ''}>${esc(t)}</td>`;
      }
      case 'pot': return `<td class="mono num">${fmtBb(r.pot_cents, bb)}</td>`;
      case 'net': {
        const c = r.net_cents > 0 ? 'pos' : r.net_cents < 0 ? 'neg' : 'dim';
        const tip = r.allin ? ` data-tip="All-in EV ${fmtBb(r.allin_ev_cents, bb, true)} bb"` : '';
        return `<td class="mono num ${c}"${tip}>${fmtBb(r.net_cents, bb, true)}${r.allin ? '<i class="lab-allin" aria-label="all-in">●</i>' : ''}</td>`;
      }
      case 'stakes': return `<td class="mono">${esc(r.stakes)}</td>`;
      case 'rake': {
        const tip = [`Rake ${money(r.rake_cents)}`, r.jackpot_cents && `Jackpot ${money(r.jackpot_cents)}`, r.other_fees_cents && `Other fees ${money(r.other_fees_cents)}`].filter(Boolean).join(' · ');
        return `<td class="mono num${r.rake_cents ? '' : ' dim'}" data-tip="${tip}">${fmtBb(r.rake_cents, bb)}</td>`;
      }
      case 'filename': return `<td class="lab-file" data-tip="${esc(r.filename)}">${esc(r.filename)}</td>`;
      case 'eff': return `<td class="mono num">${fmtBb(r.eff_stack_cents, bb)}</td>`;
      case 'players': return `<td class="mono num">${r.players}</td>`;
      case 'source': return `<td>${esc(r.source)}</td>`;
      case 'uploader': return `<td>${esc(S.names[r.uploader] || r.uploader)}</td>`;
      default: return '<td></td>';
    }
  }

  function renderHands(body) {
    const all = sorted();
    const pages = pageCount(all.length);
    S.page = Math.min(Math.max(1, S.page), pages);
    const rows = page(all, S.page);
    const count = $('lab-count');
    if (count) count.textContent = `${all.length.toLocaleString()} hands${all.length !== S.rows.length ? ` of ${S.rows.length.toLocaleString()}` : ''} · ${S.selected.size.toLocaleString()} selected`;
    if (!S.rows.length) {
      body.innerHTML = `<div class="lab-empty"><p>No hands yet. Upload a hand history in UPLOADS.</p><button type="button" class="btn primary" data-goto="uploads">GO TO UPLOADS</button></div>`;
      return;
    }
    const hs = headerState(rows, S.selected);
    const openId = panel.id();
    const trs = rows.map(r => `<tr data-id="${esc(r.id)}" tabindex="0" class="${r.id === openId ? 'open' : ''}${r.id === S.flash ? ' flash' : ''}${S.selected.has(r.id) ? ' sel' : ''}">
      <td class="lab-selc"><input type="checkbox" data-sel="${esc(r.id)}" aria-label="Select hand ${esc(r.hand_id)}"${S.selected.has(r.id) ? ' checked' : ''}></td>
      ${COLUMNS.map(c => cell(c.key, r)).join('')}</tr>`).join('');
    const first = (S.page - 1) * PAGE_SIZE + 1, last = Math.min(all.length, S.page * PAGE_SIZE);
    body.innerHTML = `
      <div class="lab-tablewrap">
        <table class="lab-table">
          <thead><tr><th class="lab-selc"><input type="checkbox" data-selall aria-label="Select every hand on this page"${hs === 'all' ? ' checked' : ''}></th>
            ${COLUMNS.map(c => sortHead(c, S.sort, c.key === 'tag' ? 'lab-tagc' : '')).join('')}</tr></thead>
          <tbody>${trs || `<tr><td colspan="${COLUMNS.length + 1}" class="lab-none">No hands match these filters.</td></tr>`}</tbody>
        </table>
      </div>
      ${pagerHtml(S.page, pages, all.length ? `rows ${first.toLocaleString()}–${last.toLocaleString()} of ${all.length.toLocaleString()}` : '')}
      ${S.selected.size ? `<div class="lab-selbar" role="toolbar" aria-label="Selected hands"><span>${S.selected.size.toLocaleString()} selected</span>
        <button type="button" class="btn sm danger" data-selbar="delete">DELETE SELECTED</button>
        <button type="button" class="btn sm" data-selbar="note">ADD NOTE</button>
        <button type="button" class="btn sm ghost" data-selbar="clear">CLEAR</button></div>` : ''}`;
    const all1 = body.querySelector('[data-selall]');
    if (all1) all1.indeterminate = hs === 'some';
    if (S.flash) setTimeout(() => { S.flash = null; main.querySelector('tr.flash')?.classList.remove('flash'); }, 1600);
  }

  function pagerHtml(cur, total, label) {
    if (total <= 1) return label ? `<div class="lab-pager"><span class="dim">${label}</span></div>` : '';
    return `<div class="lab-pager">
      <button type="button" class="btn xs ghost" data-page="${cur - 1}" ${cur === 1 ? 'disabled' : ''} aria-label="Previous page">‹</button>
      ${pagerItems(cur, total).map(p => p ? `<button type="button" class="btn xs ${p === cur ? 'active' : 'ghost'}" data-page="${p}"${p === cur ? ' aria-current="page"' : ''}>${p}</button>` : '<span class="dim">…</span>').join('')}
      <button type="button" class="btn xs ghost" data-page="${cur + 1}" ${cur === total ? 'disabled' : ''} aria-label="Next page">›</button>
      <span class="dim">${label}</span></div>`;
  }

  function openPanel(id) {
    const r = S.byId.get(id);
    if (!r) return;
    panel.open(r);
    main.querySelectorAll('tr.open').forEach(t => t.classList.remove('open'));
    main.querySelector(`tr[data-id="${CSS.escape(id)}"]`)?.classList.add('open');
  }

  function stepPanel(delta) {
    const s = stepHand(orderIds(), panel.id(), delta);
    if (!s) return;
    if (s.page !== S.page) { S.page = s.page; renderBody(); }
    openPanel(s.id);
    main.querySelector(`tr[data-id="${CSS.escape(s.id)}"]`)?.scrollIntoView({ block: 'nearest' });
  }

  async function deleteSelected() {
    const ids = [...S.selected];
    if (!confirm(`Delete ${plural(ids.length, 'hand')}? Their tags and notes go too. Uploading the file again brings the hands back.`)) return;
    try {
      await req('POST', '/api/hands/delete', { ids });
      if (ids.includes(panel.id())) panel.close();
      S.selected.clear();
      await refresh();
      toast(`${plural(ids.length, 'hand')} deleted`);
    } catch (e) { toast(plainError(e), true); }
  }

  // ------------------------------------------------------------- NOTE BOX

  const noteDlg = $('lab-note');
  let note = null;
  function openNote(ids) {
    const rows = ids.map(id => S.byId.get(id)).filter(Boolean);
    if (!rows.length) return;
    const init = noteInitial(rows);
    note = { ids: rows.map(r => r.id), init, tag: undefined };
    const mixedNote = init.note === null;
    noteDlg.innerHTML = `<div class="lab-dlg-in">
      <h2>Tag and note <span class="dim">${rows.length === 1 ? esc(handSummary(rows[0])) : `${rows.length.toLocaleString()} hands`}</span></h2>
      <div class="lab-swatches" role="group" aria-label="Tag colour">
        ${[null, ...COLOURS].map(c => `<button type="button" class="lab-sw${c ? '' : ' none'}" data-swatch="${c ?? ''}" aria-label="${c ? c : 'No tag'}"${c ? ` style="background:${COLOUR_HEX[c]}"` : ''}></button>`).join('')}
      </div>
      <textarea maxlength="2000" rows="5" placeholder="${mixedNote ? 'Different notes. Type to replace them all.' : 'Comment'}">${esc(init.note ?? '')}</textarea>
      <div class="lab-notecount mono dim"></div>
      <div class="btn-row"><button type="button" class="btn primary" data-note="save">SAVE</button><button type="button" class="btn ghost" data-note="cancel">CANCEL</button></div>
    </div>`;
    paintSwatches();
    countNote();
    noteDlg.showModal();
    noteDlg.querySelector('textarea').focus();
  }
  function paintSwatches() {
    const chosen = note.tag !== undefined ? note.tag : note.init.tag;
    noteDlg.querySelectorAll('[data-swatch]').forEach(b => {
      const on = chosen !== undefined && (b.dataset.swatch || null) === chosen;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
    });
  }
  function countNote() {
    const t = noteDlg.querySelector('textarea');
    noteDlg.querySelector('.lab-notecount').textContent = `${t.value.length} / 2000`;
  }
  async function saveNote() {
    const text = noteDlg.querySelector('textarea').value;
    const body = noteBody(note.ids, note.init, note.tag, text);
    if (!('tag' in body) && !('note' in body)) { noteDlg.close(); return; }
    const btn = noteDlg.querySelector('[data-note="save"]');
    btn.disabled = true;
    try {
      await req('POST', '/api/hands/note', body);
      for (const id of note.ids) {
        const r = S.byId.get(id);
        if (!r) continue;
        if ('tag' in body) r.tag = body.tag;
        if ('note' in body) r.note = body.note;
        panel.update(r);
      }
      noteDlg.close();
      renderBody();
    } catch (e) {
      btn.disabled = false;
      toast(plainError(e), true);
    }
  }
  noteDlg.addEventListener('click', e => {
    if (e.target === noteDlg) { noteDlg.close(); return; }
    const sw = e.target.closest('[data-swatch]');
    if (sw) { note.tag = sw.dataset.swatch || null; paintSwatches(); return; }
    const b = e.target.closest('[data-note]');
    if (b?.dataset.note === 'save') saveNote();
    else if (b?.dataset.note === 'cancel') noteDlg.close();
  });
  noteDlg.addEventListener('input', countNote);

  // ------------------------------------------------------------- results

  let chart = null;
  function renderResults(body) {
    const rows = filtered();
    if (!rows.length) {
      body.innerHTML = `<div class="lab-empty"><p>${S.rows.length ? 'No hands in this range.' : 'No hands yet. Upload a hand history in UPLOADS.'}</p></div>`;
      chart = null;
      return;
    }
    const st = resultStats(rows);
    const mixed = !S.filter.uploader && new Set(rows.map(r => r.uploader)).size > 1;
    const sgn = v => `${v > 0 ? '+' : ''}${v.toFixed(2)}`;
    const stat = (label, v, cls = '') => `<div class="rep-stat"><label>${label}</label><b class="${cls}">${v}</b></div>`;
    const tone = v => v > 0 ? 'pos' : v < 0 ? 'neg' : '';
    body.innerHTML = `
      ${mixed ? `<p class="lab-warn">This adds up several players' results. Pick an uploader to see one person's graph.</p>` : ''}
      <div class="rep-summary lab-stats">
        ${stat('Hands', st.hands.toLocaleString())}
        ${stat('Net (bb)', sgn(st.net), tone(st.net))}
        ${stat('bb/100', sgn(st.bb100), tone(st.bb100))}
        ${stat('All-in EV (bb)', sgn(st.ev), tone(st.ev))}
        ${stat('All-in EV bb/100', sgn(st.ev100), tone(st.ev100))}
        ${stat('Rake (won pots, bb)', st.rake.toFixed(2))}
      </div>
      <div class="lab-chartwrap"><canvas id="lab-chart" aria-label="Cumulative result in big blinds: net in green, all-in EV in orange"></canvas><div class="lab-charttip hidden"></div></div>`;
    chart = { series: resultSeries(rows), hover: -1 };
    drawChart();
  }

  function niceStep(span) {
    const raw = span / 6 || 1, p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
    return (m <= 1 ? 1 : m <= 2 ? 2 : m <= 5 ? 5 : 10) * p;
  }

  function drawChart() {
    const cv = $('lab-chart');
    if (!cv || !chart) return;
    const rect = cv.getBoundingClientRect();
    if (rect.width < 10) return;
    const dpr = window.devicePixelRatio || 1;
    const wantW = Math.round(rect.width * dpr), wantH = Math.round(rect.height * dpr);
    if (cv.width !== wantW || cv.height !== wantH) { cv.width = wantW; cv.height = wantH; }
    const ctx = cv.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const W = rect.width, H = rect.height, L = 64, R = 16, T = 34, B = 26;
    ctx.clearRect(0, 0, W, H);
    const { net, ev } = chart.series, n = net.length - 1;
    let lo = Math.min(0, ...net, ...ev), hi = Math.max(0, ...net, ...ev);
    if (hi - lo < 1) { hi += 0.5; lo -= 0.5; }
    const step = niceStep(hi - lo);
    lo = Math.floor(lo / step) * step; hi = Math.ceil(hi / step) * step;
    const x = i => L + (W - L - R) * (n ? i / n : 0);
    const y = v => T + (H - T - B) * (1 - (v - lo) / (hi - lo));
    chart.geo = { L, R, W, n, x };
    ctx.font = '10px IBM Plex Mono';
    ctx.textAlign = 'right'; ctx.textBaseline = 'middle';
    for (let v = lo; v <= hi + step / 2; v += step) {
      ctx.strokeStyle = Math.abs(v) < step / 2 ? '#5a5a5a' : '#262626';
      ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(L, Math.round(y(v)) + 0.5); ctx.lineTo(W - R, Math.round(y(v)) + 0.5); ctx.stroke();
      ctx.fillStyle = '#8a8a8a';
      ctx.fillText(`${+v.toFixed(2)} bb`, L - 6, y(v));
    }
    ctx.textAlign = 'center'; ctx.textBaseline = 'top';
    const xs = niceStep(n * 6 / 8);
    for (let i = 0; i <= n; i += Math.max(1, Math.round(xs))) ctx.fillText(String(i), x(i), H - B + 6);
    const line = (vals, colour) => {
      ctx.strokeStyle = colour; ctx.lineWidth = 2; ctx.lineJoin = 'round';
      ctx.beginPath();
      vals.forEach((v, i) => (i ? ctx.lineTo(x(i), y(v)) : ctx.moveTo(x(i), y(v))));
      ctx.stroke();
    };
    line(ev, '#f28c26');
    line(net, '#43984a');
    const sg = v => `${v > 0 ? '+' : ''}${v.toFixed(1)} bb`;
    ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.font = '11px IBM Plex Mono';
    ctx.fillStyle = '#43984a'; ctx.fillRect(L + 4, 14, 14, 3);
    ctx.fillStyle = '#e6e6e6'; ctx.fillText(`Net ${sg(net[n])}`, L + 24, 16);
    const w = ctx.measureText(`Net ${sg(net[n])}`).width;
    ctx.fillStyle = '#f28c26'; ctx.fillRect(L + 40 + w, 14, 14, 3);
    ctx.fillStyle = '#e6e6e6'; ctx.fillText(`All-in EV ${sg(ev[n])}`, L + 60 + w, 16);
    const hv = chart.hover;
    if (hv > 0) {
      ctx.strokeStyle = '#6a6a6a'; ctx.lineWidth = 1;
      ctx.beginPath(); ctx.moveTo(Math.round(x(hv)) + 0.5, T); ctx.lineTo(Math.round(x(hv)) + 0.5, H - B); ctx.stroke();
      for (const [vals, c] of [[ev, '#f28c26'], [net, '#43984a']]) {
        ctx.fillStyle = c; ctx.beginPath(); ctx.arc(x(hv), y(vals[hv]), 3.5, 0, 2 * Math.PI); ctx.fill();
      }
    }
  }

  function chartIndex(e) {
    const cv = $('lab-chart');
    if (!cv || !chart?.geo) return -1;
    const { L, R, W, n } = chart.geo;
    const px = e.clientX - cv.getBoundingClientRect().left;
    if (px < L - 4 || px > W - R + 4 || !n) return -1;
    return Math.max(1, Math.min(n, Math.round((px - L) / (W - L - R) * n)));
  }

  function hoverChart(e) {
    const i = chartIndex(e);
    if (i === chart.hover) return;
    chart.hover = i;
    drawChart();
    const tip = main.querySelector('.lab-charttip');
    if (i < 1) { tip.classList.add('hidden'); return; }
    const r = chart.series.rows[i - 1], { net, ev } = chart.series;
    tip.innerHTML = `<b>Hand ${i}</b> · ${esc(r.played_at.slice(0, 16))}<br>
      <span class="pos">Net ${(net[i] > 0 ? '+' : '') + net[i].toFixed(2)} bb</span> · <span class="lab-orange">All-in EV ${(ev[i] > 0 ? '+' : '') + ev[i].toFixed(2)} bb</span><br>
      This hand ${fmtBb(r.net_cents, r.bb_cents, true)} bb${r.allin ? ` (all-in EV ${fmtBb(r.allin_ev_cents, r.bb_cents, true)})` : ''} · ${esc(r.position)} ${cardsHtml(sortCards(r.hero_cards))}`;
    tip.classList.remove('hidden');
    const wrap = main.querySelector('.lab-chartwrap').getBoundingClientRect();
    const px = chart.geo.x(i);
    tip.style.left = `${Math.min(px + 12, wrap.width - tip.offsetWidth - 8)}px`;
    tip.style.top = `40px`;
  }

  function gotoHand(id) {
    const ids = orderIds();
    const i = ids.indexOf(id);
    if (i < 0) return;
    S.page = pageOf(i);
    S.flash = id;
    setTab('hands');
    main.querySelector(`tr[data-id="${CSS.escape(id)}"]`)?.scrollIntoView({ block: 'center' });
  }

  // ------------------------------------------------------------- uploads

  function renderUploads(body) {
    const list = sortSessions(S.sessions.filter(s => !S.filter.uploader || s.uploader === S.filter.uploader), S.sSort.key, S.sSort.dir, S.names);
    const count = $('lab-count');
    if (count) count.textContent = `${plural(list.length, 'file')} · ${S.sSelected.size} selected`;
    if (!S.sessions.length) {
      body.innerHTML = `<div class="lab-empty"><p>No uploads yet. Press UPLOAD to import GGPoker hand histories (.txt), one file or a whole folder.</p></div>`;
      return;
    }
    const hs = headerState(list, S.sSelected);
    body.innerHTML = `
      <div class="lab-tablewrap">
        <table class="lab-table lab-sessions">
          <thead><tr><th class="lab-selc"><input type="checkbox" data-sselall aria-label="Select every file"${hs === 'all' ? ' checked' : ''}></th>
            ${SESSION_COLUMNS.map(c => sortHead(c, S.sSort).replace('data-sort=', 'data-ssort=')).join('')}</tr></thead>
          <tbody>${list.map(s => `<tr class="${S.sSelected.has(s.key) ? 'sel' : ''}">
            <td class="lab-selc"><input type="checkbox" data-ssel="${esc(s.key)}" aria-label="Select ${esc(s.filename)}"${S.sSelected.has(s.key) ? ' checked' : ''}></td>
            <td class="mono">${esc(dayRange(s))}</td>
            <td class="mono num"${s.rejected ? ` data-tip="${s.rejected} hands were rejected by the parser"` : ''}>${s.tracked.toLocaleString()}${s.rejected ? ` <span class="dim">(+${s.rejected} rejected)</span>` : ''}</td>
            <td class="lab-file"><button type="button" class="lab-link" data-session-open="${esc(s.key)}" data-tip="${esc(s.filename)} · show its hands">${esc(s.filename)}</button></td>
            <td class="mono">${esc(fmtUnix(s.uploaded_at))}</td>
            <td>${esc(S.names[s.uploader] || s.uploader)}</td></tr>`).join('') || `<tr><td colspan="6" class="lab-none">No files from this uploader.</td></tr>`}</tbody>
        </table>
      </div>
      ${S.sSelected.size ? `<div class="lab-selbar" role="toolbar" aria-label="Selected files"><span>${S.sSelected.size} selected</span>
        <button type="button" class="btn sm danger" data-sselbar="delete">DELETE SELECTED</button>
        <button type="button" class="btn sm ghost" data-sselbar="clear">CLEAR</button></div>` : ''}`;
    const a = body.querySelector('[data-sselall]');
    if (a) a.indeterminate = hs === 'some';
  }

  async function deleteSessions() {
    const keys = [...S.sSelected];
    const gone = S.rows.filter(r => r.sessions.every(k => keys.includes(k))).length;
    if (!confirm(`Delete ${plural(keys.length, 'file')}? ${plural(gone, 'hand')} go with them (hands also in another file stay).`)) return;
    try {
      const r = await req('POST', '/api/hands/sessions/delete', { keys });
      S.sSelected.clear();
      if (keys.includes(S.filter.session)) S.filter.session = '';
      await refresh();
      toast(`${plural(r.deleted_sessions, 'file')} and ${plural(r.deleted_hands, 'hand')} deleted`);
    } catch (e) { toast(plainError(e), true); }
  }

  // ------------------------------------------------------------- upload dialog

  const upDlg = $('lab-upload');
  const up = { who: '', adding: false, err: '', running: false, progress: null, report: null };

  function openUpload() {
    const stored = store.get(localStorage, UPLOADER_KEY);
    up.who = S.names[stored] ? stored : '';
    Object.assign(up, { adding: false, err: '', running: false, progress: null, report: null });
    renderUpload();
    upDlg.showModal();
  }

  function renderUpload() {
    const ready = !!up.who && !up.running && !up.adding;
    const sorted = [...S.uploaders].sort((a, b) => a.name.localeCompare(b.name));
    const picker = up.adding
      ? `<div class="lab-upl-add">
          <input type="text" id="lab-upl-name" maxlength="40" placeholder="Your name" aria-label="New uploader name">
          <button type="button" class="btn sm primary" data-upl="add-save">SAVE</button>
          <button type="button" class="btn sm ghost" data-upl="add-cancel">CANCEL</button>
        </div>
        ${up.err ? `<p class="lab-err">${esc(up.err)}</p>` : ''}
        ${sorted.some(u => !u.sessions) ? `<div class="lab-upl-unused dim">Unused names: ${sorted.filter(u => !u.sessions).map(u => `<span class="lab-chip">${esc(u.name)}<button type="button" data-upl-del="${esc(u.id)}" aria-label="Remove ${esc(u.name)}" data-tip="Remove this name (it has no uploads)">✕</button></span>`).join('')}</div>` : ''}`
      : `<div class="lab-upl-pick">
          <label class="lab-f">Uploader <select id="lab-upl-who"${up.running ? ' disabled' : ''}><option value="">Choose who is uploading…</option>${sorted.map(u => opt(u.id, u.name, up.who)).join('')}</select></label>
          <button type="button" class="btn sm" data-upl="add"${up.running ? ' disabled' : ''} data-tip="Add a name to the shared list">+ ADD</button>
        </div>`;
    const tip = up.who ? '' : ' data-tip="Choose an uploader first"';
    let status = '';
    if (up.progress && !up.report) {
      const p = up.progress;
      status = `<div class="lab-progress"><div style="width:${(p.done / Math.max(1, p.total) * 100).toFixed(1)}%"></div></div><p class="dim">Uploading: batch ${p.done} of ${p.total}${p.note ? ` · ${esc(p.note)}` : ''}</p>`;
    }
    if (up.report) status += up.report;
    upDlg.innerHTML = `<div class="lab-dlg-in">
      <h2>Upload hand histories <span class="dim">GGPoker cash games, .txt</span></h2>
      ${picker}
      <div class="lab-upl-btns">
        <span${tip}><button type="button" class="lab-upl-big" data-upl="file"${ready ? '' : ' disabled'}>File upload<small>one or more .txt files</small></button></span>
        <span${tip}><button type="button" class="lab-upl-big" data-upl="folder"${ready ? '' : ' disabled'}>Folder upload<small>every .txt file in a folder</small></button></span>
      </div>
      <input type="file" id="lab-file" accept=".txt" multiple hidden>
      <input type="file" id="lab-folder" webkitdirectory multiple hidden>
      ${status}
      <div class="btn-row"><button type="button" class="btn${up.report ? ' primary' : ' ghost'}" data-upl="done"${up.running ? ' disabled' : ''}>${up.report ? 'DONE' : 'CLOSE'}</button></div>
    </div>`;
    if (up.adding) {
      const inp = $('lab-upl-name');
      inp.focus();
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter') { e.preventDefault(); addUploader(); }
        if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); up.adding = false; up.err = ''; renderUpload(); }
      });
    }
  }

  async function reloadUploaders() {
    const u = await req('GET', '/api/hands/uploaders');
    S.uploaders = u.uploaders || [];
    S.names = Object.fromEntries(S.uploaders.map(x => [x.id, x.name]));
  }

  async function addUploader() {
    const name = $('lab-upl-name').value;
    try {
      const u = await req('POST', '/api/hands/uploaders', { name });
      await reloadUploaders();
      up.who = u.id;
      store.set(localStorage, UPLOADER_KEY, u.id);
      up.adding = false; up.err = '';
    } catch (e) { up.err = plainError(e); }
    renderUpload();
  }

  async function removeUploader(id) {
    try {
      await req('POST', '/api/hands/uploaders/delete', { id });
      await reloadUploaders();
      if (up.who === id) up.who = '';
      if (S.filter.uploader === id) setFilter('uploader', '');
    } catch (e) { up.err = plainError(e); }
    renderUpload();
  }

  async function runUpload(fileList, source) {
    const who = up.who;
    if (!who) return;
    const all = [...fileList];
    const txt = all.filter(f => /\.txt$/i.test(f.name));
    const skipped = all.length - txt.length;
    if (!txt.length) { up.report = `<p class="lab-err">No .txt files found${skipped ? ` (${skipped} other files skipped)` : ''}.</p>`; renderUpload(); return; }
    const batches = [];
    let cur = [], size = 0;
    for (const f of txt) {
      if (cur.length && size + f.size > BATCH_BYTES) { batches.push(cur); cur = []; size = 0; }
      cur.push(f); size += f.size;
    }
    if (cur.length) batches.push(cur);
    up.running = true; up.report = null;
    up.progress = { done: 0, total: batches.length, note: `${txt.length} .txt files${skipped ? `, ${skipped} other files skipped` : ''}` };
    renderUpload();
    const results = [];
    let failed = null;
    for (const batch of batches) {
      try {
        const files = await Promise.all(batch.map(async f => ({ filename: f.name, text: await f.text() })));
        const r = await req('POST', '/api/hands/upload', { uploader: who, source, files });
        r.files.forEach((x, k) => results.push({ ...x, shown: batch[k].webkitRelativePath || batch[k].name }));
      } catch (e) { failed = plainError(e); break; }
      up.progress.done++;
      renderUpload();
    }
    up.running = false;
    const imp = results.reduce((s, f) => s + f.imported, 0);
    const dup = results.reduce((s, f) => s + f.duplicates, 0);
    const rej = results.reduce((s, f) => s + f.rejected.length, 0);
    const problems = results.filter(f => f.error || f.rejected.length);
    up.report = `
      <p class="lab-upl-sum"><b>${plural(results.length, 'file')} · ${imp.toLocaleString()} hands imported for ${esc(S.names[who] || who)} · ${dup.toLocaleString()} duplicates skipped · ${rej.toLocaleString()} hands rejected</b></p>
      ${skipped ? `<p class="dim">${txt.length} .txt files, ${skipped} other files skipped.</p>` : ''}
      ${failed ? `<p class="lab-err">The upload stopped: ${esc(failed)}</p>` : ''}
      ${problems.length ? `<div class="lab-upl-problems">${problems.map(f => `<div><b>${esc(f.shown)}</b>${f.error ? ` <span class="lab-err">${esc(f.error)}</span>` : ''}
        ${f.rejected.length ? `<ul>${f.rejected.slice(0, 50).map(x => `<li><span class="mono">${esc(x.hand_id)}</span> ${esc(x.reason)}</li>`).join('')}${f.rejected.length > 50 ? `<li class="dim">… and ${f.rejected.length - 50} more</li>` : ''}</ul>` : ''}</div>`).join('')}</div>` : ''}`;
    renderUpload();
    upDlg.querySelector('[data-upl="done"]')?.focus();
  }

  upDlg.addEventListener('click', e => {
    if (e.target === upDlg && !up.running) { upDlg.close(); return; }
    const del = e.target.closest('[data-upl-del]');
    if (del) { removeUploader(del.dataset.uplDel); return; }
    const b = e.target.closest('[data-upl]');
    if (!b || b.disabled) return;
    const what = b.dataset.upl;
    if (what === 'add') { up.adding = true; up.err = ''; renderUpload(); }
    else if (what === 'add-cancel') { up.adding = false; up.err = ''; renderUpload(); }
    else if (what === 'add-save') addUploader();
    else if (what === 'file') $('lab-file').click();
    else if (what === 'folder') $('lab-folder').click();
    else if (what === 'done') upDlg.close();
  });
  upDlg.addEventListener('change', e => {
    if (e.target.id === 'lab-upl-who') {
      up.who = e.target.value;
      store.set(localStorage, UPLOADER_KEY, up.who);
      renderUpload();
    } else if (e.target.id === 'lab-file' || e.target.id === 'lab-folder') {
      runUpload(e.target.files, e.target.id === 'lab-file' ? 'file' : 'folder');
    }
  });
  upDlg.addEventListener('cancel', e => { if (up.running) e.preventDefault(); });
  upDlg.addEventListener('close', () => { if (up.report) refresh().catch(err => toast(plainError(err), true)); });

  // ------------------------------------------------------------- events

  rail.addEventListener('click', e => {
    const b = e.target.closest('[data-lab-tab]');
    if (b) setTab(b.dataset.labTab);
  });

  main.addEventListener('click', e => {
    const t = e.target;
    const sortB = t.closest('[data-sort]');
    if (sortB) {
      const k = sortB.dataset.sort;
      S.sort = { key: k, dir: S.sort.key === k ? -S.sort.dir : firstDir(k) };
      S.page = 1;
      renderBody();
      return;
    }
    const ssortB = t.closest('[data-ssort]');
    if (ssortB) {
      const k = ssortB.dataset.ssort;
      S.sSort = { key: k, dir: S.sSort.key === k ? -S.sSort.dir : sessionFirstDir(k) };
      renderBody();
      return;
    }
    const pg = t.closest('[data-page]');
    if (pg && !pg.disabled) { S.page = +pg.dataset.page; renderBody(); main.querySelector('.lab-tablewrap')?.scrollTo({ top: 0 }); return; }
    const q = t.closest('[data-quick]');
    if (q) { const r = quickRange(q.dataset.quick); S.filter.from = r.from; setFilter('to', r.to); return; }
    if (t.closest('[data-chip-clear]')) { setFilter('session', ''); return; }
    if (t.closest('[data-goto]')) { setTab(t.closest('[data-goto]').dataset.goto); return; }
    if (t.closest('[data-upload-open]')) { openUpload(); return; }
    const so = t.closest('[data-session-open]');
    if (so) { S.filter.session = so.dataset.sessionOpen; S.page = 1; setTab('hands'); return; }
    const tagB = t.closest('[data-tag-id]');
    if (tagB) { openNote([tagB.dataset.tagId]); return; }
    // selection (click, so shift is known)
    const sel = t.closest('[data-sel]');
    if (sel) {
      const id = sel.dataset.sel;
      const pageIds = page(sorted(), S.page).map(r => r.id);
      const ids = e.shiftKey && S.lastClick ? rangeIds(pageIds, S.lastClick, id) : [id];
      ids.forEach(x => (sel.checked ? S.selected.add(x) : S.selected.delete(x)));
      S.lastClick = id;
      renderBody();
      return;
    }
    if (t.closest('[data-selall]')) {
      const pageRows = page(sorted(), S.page);
      const on = headerState(pageRows, S.selected) !== 'all';
      pageRows.forEach(r => (on ? S.selected.add(r.id) : S.selected.delete(r.id)));
      renderBody();
      return;
    }
    const ssel = t.closest('[data-ssel]');
    if (ssel) {
      const key = ssel.dataset.ssel;
      const keys = [...main.querySelectorAll('[data-ssel]')].map(x => x.dataset.ssel);
      const list = e.shiftKey && S.sLastClick ? rangeIds(keys, S.sLastClick, key) : [key];
      list.forEach(x => (ssel.checked ? S.sSelected.add(x) : S.sSelected.delete(x)));
      S.sLastClick = key;
      renderBody();
      return;
    }
    if (t.closest('[data-sselall]')) {
      const keys = [...main.querySelectorAll('[data-ssel]')].map(x => x.dataset.ssel);
      const on = !keys.every(k => S.sSelected.has(k));
      keys.forEach(k => (on ? S.sSelected.add(k) : S.sSelected.delete(k)));
      renderBody();
      return;
    }
    const sb = t.closest('[data-selbar]');
    if (sb) {
      if (sb.dataset.selbar === 'delete') deleteSelected();
      else if (sb.dataset.selbar === 'note') openNote([...S.selected]);
      else { S.selected.clear(); renderBody(); }
      return;
    }
    const ssb = t.closest('[data-sselbar]');
    if (ssb) {
      if (ssb.dataset.sselbar === 'delete') deleteSessions();
      else { S.sSelected.clear(); renderBody(); }
      return;
    }
    if (t.id === 'lab-chart' && chart) {
      const i = chartIndex(e);
      if (i > 0) gotoHand(chart.series.rows[i - 1].id);
      return;
    }
    const tr = t.closest('tr[data-id]');
    if (tr && !t.closest('.lab-selc, .lab-tagc')) openPanel(tr.dataset.id);
  });

  main.addEventListener('change', e => {
    const f = e.target.dataset?.f;
    if (f) setFilter(f, e.target.value);
  });
  main.addEventListener('keydown', e => {
    const tr = e.target.closest?.('tr[data-id]');
    if (tr && e.key === 'Enter' && e.target === tr) { e.preventDefault(); openPanel(tr.dataset.id); }
  });
  let raf = 0;
  main.addEventListener('mousemove', e => {
    if (e.target.id !== 'lab-chart' || !chart) return;
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => hoverChart(e));
  });
  main.addEventListener('mouseout', e => {
    if (e.target.id !== 'lab-chart' || !chart) return;
    chart.hover = -1;
    drawChart();
    main.querySelector('.lab-charttip')?.classList.add('hidden');
  });
  window.addEventListener('resize', () => { if (S.tab === 'results') drawChart(); });

  // ------------------------------------------------------------- contract

  return {
    async open(route) {
      if (!S.loaded) renderTab();
      await load();
      const want = TABS.includes(route?.[0]) ? route[0] : (S.rows.length ? 'hands' : 'uploads');
      setTab(want);
    },
    redraw() { if (S.tab === 'results') drawChart(); },
    suspend() {
      panel.close();
      if (noteDlg.open) noteDlg.close();
      if (upDlg.open && !up.running) upDlg.close();
    },
  };
}
