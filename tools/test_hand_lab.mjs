// Study Lab hand tracker, the page's pure logic (web/js/hand_lab_data.js).
// Run: node tools/test_hand_lab.mjs
// The two hand details are the server's HandDetail for made-up fixtures
// (crates/server/src/hands/tests.rs: ALLIN and
// TURN_FOLD); real hand histories are private and never committed.
import assert from 'node:assert/strict';
import {
  fmtBb, bbShort, actionText, sortCards, handKey, actionString, filterHands, sortHands, firstDir,
  page, pageCount, pagerItems, headerState, rangeIds, stepHand, noteInitial, noteBody,
  resultSeries, resultStats, seatSlots, replaySteps, replayStart, quickRange, dayRange, PAGE_SIZE,
} from '../web/js/hand_lab_data.js';

const ALLIN = {"bb_cents":2,"button_seat":1,"cash_drop_cents":0,"cashout":[],"eff_stack_cents":220,"fees":{"jackpot_cents":3,"other_cents":0,"rake_cents":6},"game":"NL Hold'em","hand_id":"RC9000000002","hero":{"allin":true,"allin_equity":0.40984135994543025,"allin_ev_cents":-41,"net_cents":217},"max_seats":6,"played_at":"2026/11/30 08:40:00","players":[{"cards":null,"in_at_end":false,"is_hero":false,"name":"bb000001","position":"BTN","seat":1,"stack_cents":250},{"cards":["Td","9d"],"in_at_end":true,"is_hero":true,"name":"Hero","position":"SB","seat":2,"stack_cents":220},{"cards":["Ac","Qs"],"in_at_end":true,"is_hero":false,"name":"bb000003","position":"BB","seat":3,"stack_cents":300},{"cards":null,"in_at_end":false,"is_hero":false,"name":"bb000004","position":"UTG","seat":4,"stack_cents":260},{"cards":null,"in_at_end":false,"is_hero":false,"name":"bb000005","position":"HJ","seat":5,"stack_cents":200},{"cards":null,"in_at_end":false,"is_hero":false,"name":"bb000006","position":"CO","seat":6,"stack_cents":190}],"posts":[{"amount_cents":1,"kind":"sb","seat":2},{"amount_cents":2,"kind":"bb","seat":3}],"pot_cents":446,"runs":[],"sb_cents":1,"showdown":[{"cards":["Td","9d"],"collected_cents":437,"seat":2,"shown":true},{"cards":["Ac","Qs"],"collected_cents":0,"seat":3,"shown":true}],"site":"GGPoker","stakes":"0.01/0.02","streets":[{"actions":[{"kind":"fold","seat":4},{"kind":"fold","seat":5},{"kind":"fold","seat":6},{"amount_cents":6,"kind":"raise","seat":1,"to_cents":6},{"amount_cents":23,"kind":"raise","seat":2,"to_cents":24},{"allin":true,"amount_cents":298,"kind":"raise","seat":3,"to_cents":300},{"kind":"fold","seat":1},{"allin":true,"amount_cents":196,"kind":"call","seat":2,"to_cents":220}],"cards":[],"players_start":6,"pot_start_cents":3,"street":"preflop","uncalled":[{"amount_cents":80,"seat":3}]},{"actions":[],"cards":["9s","4h","2c"],"players_start":2,"pot_start_cents":446,"street":"flop","uncalled":[]},{"actions":[],"cards":["Kd"],"players_start":2,"pot_start_cents":446,"street":"turn","uncalled":[]},{"actions":[],"cards":["9c"],"players_start":2,"pot_start_cents":446,"street":"river","uncalled":[]}],"table":"RushAndCash2"};
const TURN_FOLD = {"hand_id":"RC9000000003","played_at":"2026/12/01 01:02:03","site":"GGPoker","game":"NL Hold'em","stakes":"0.01/0.02","sb_cents":1,"bb_cents":2,"table":"RushAndCash3","max_seats":6,"button_seat":1,"pot_cents":57,"eff_stack_cents":200,"players":[{"seat":1,"name":"cc000001","position":"BTN","stack_cents":200,"is_hero":false,"cards":null,"in_at_end":false},{"seat":2,"name":"cc000002","position":"SB","stack_cents":200,"is_hero":false,"cards":null,"in_at_end":false},{"seat":3,"name":"Hero","position":"BB","stack_cents":200,"is_hero":true,"cards":["As","Qc"],"in_at_end":false},{"seat":4,"name":"cc000004","position":"UTG","stack_cents":200,"is_hero":false,"cards":null,"in_at_end":false},{"seat":5,"name":"cc000005","position":"HJ","stack_cents":200,"is_hero":false,"cards":null,"in_at_end":true},{"seat":6,"name":"cc000006","position":"CO","stack_cents":200,"is_hero":false,"cards":null,"in_at_end":false}],"posts":[{"seat":2,"kind":"sb","amount_cents":1},{"seat":3,"kind":"bb","amount_cents":2}],"streets":[{"street":"preflop","cards":[],"pot_start_cents":3,"players_start":6,"actions":[{"seat":4,"kind":"fold"},{"seat":5,"kind":"raise","amount_cents":5,"to_cents":5},{"seat":6,"kind":"fold"},{"seat":1,"kind":"fold"},{"seat":2,"kind":"fold"},{"seat":3,"kind":"raise","amount_cents":16,"to_cents":18},{"seat":5,"kind":"call","amount_cents":13,"to_cents":18}],"uncalled":[]},{"street":"flop","cards":["Ah","7c","2d"],"pot_start_cents":37,"players_start":2,"actions":[{"seat":3,"kind":"bet","amount_cents":10,"to_cents":10},{"seat":5,"kind":"call","amount_cents":10,"to_cents":10}],"uncalled":[]},{"street":"turn","cards":["Ks"],"pot_start_cents":57,"players_start":2,"actions":[{"seat":3,"kind":"check"},{"seat":5,"kind":"bet","amount_cents":30,"to_cents":30},{"seat":3,"kind":"fold"}],"uncalled":[{"seat":5,"amount_cents":30}]}],"showdown":[{"seat":5,"cards":null,"collected_cents":55,"shown":false}],"cashout":[],"fees":{"rake_cents":2,"jackpot_cents":0,"other_cents":0},"hero":{"net_cents":-28,"allin":false,"allin_ev_cents":-28,"allin_equity":null}};

// ---- formatting
assert.equal(fmtBb(250, 2, true), '+125.00');
assert.equal(fmtBb(-3, 2, true), '-1.50');
assert.equal(fmtBb(0, 2, true), '0.00');
assert.equal(fmtBb(1, 300, true), '0.00');
assert.equal(bbShort(23, 2), '11.5');
assert.equal(bbShort(4, 2), '2');
assert.equal(actionText({ kind: 'raise', amount_cents: 3, to_cents: 4 }, 2), 'Raise 2');
assert.equal(actionText({ kind: 'bet', amount_cents: 23, to_cents: 23 }, 2), 'Bet 11.5');
assert.equal(actionText({ kind: 'call', amount_cents: 3, to_cents: 4 }, 2), 'Call');
assert.equal(actionText({ kind: 'call', amount_cents: 226, to_cents: 246, allin: true }, 2), 'Call (all-in)');
assert.equal(actionText({ kind: 'fold' }, 2), 'Fold');
assert.deepEqual(sortCards('8d Kc'), ['Kc', '8d']);
assert.ok(handKey('Ah As') > handKey('Kd Kc'));
assert.ok(handKey('2c 2d') > handKey('As Kd'));
assert.ok(handKey('As Ks') > handKey('As Kd'));
assert.ok(handKey('Ks Ad') > handKey('As Qs'));
assert.equal(actionString({ actions: ['FFFRRRFC', '', '', ''], allin_runout: [false, true, true, true] }, 1), '—');
assert.equal(actionString({ actions: ['FRC', 'XB', '', ''], allin_runout: [false, false, false, false] }, 2), '');

// ---- filters (From and To inclusive, same-day range)
const row = (id, at, extra = {}) => ({ id, played_at: at, position: 'BTN', pot_type: 'SRP', tag: null, uploader: 'u1', sessions: ['u1/a.txt'], net_cents: 0, allin_ev_cents: 0, bb_cents: 2, rake_cents: 0, ...extra });
const rows = [
  row('a', '2026/11/30 23:59:59'),
  row('b', '2026/12/01 00:00:00', { position: 'SB', tag: 'red' }),
  row('c', '2026/12/02 10:00:00', { uploader: 'u2', sessions: ['u2/a.txt'] }),
  row('d', '2026/12/01 12:00:00', { pot_type: '3-bet' }),
];
const ids = rs => rs.map(r => r.id).sort().join('');
assert.equal(ids(filterHands(rows, { from: '2026-12-01', to: '2026-12-01' })), 'bd');
assert.equal(ids(filterHands(rows, { from: '2026-11-30' })), 'abcd');
assert.equal(ids(filterHands(rows, { to: '2026-11-30' })), 'a');
assert.equal(ids(filterHands(rows, { uploader: 'u2' })), 'c');
assert.equal(ids(filterHands(rows, { tag: 'none' })), 'acd');
assert.equal(ids(filterHands(rows, { tag: 'red', position: 'SB' })), 'b');
assert.equal(ids(filterHands(rows, { potType: '3-bet' })), 'd');
assert.equal(ids(filterHands(rows, { session: 'u2/a.txt' })), 'c');
const q = quickRange('7d', new Date(2026, 11, 3, 15));
assert.deepEqual(q, { from: '2026-11-27', to: '2026-12-03' });
assert.deepEqual(quickRange('all'), { from: '', to: '' });

// ---- sorting: default date desc; ties by date desc then id; first click direction
assert.equal(sortHands(rows).map(r => r.id).join(''), 'cdba');
const tie = [row('z', '2026/12/01 00:00:00'), row('y', '2026/12/02 00:00:00'), row('x', '2026/12/01 00:00:00')];
assert.equal(sortHands(tie, 'position', 1).map(r => r.id).join(''), 'yxz');
assert.equal(sortHands(rows, 'tag', 1)[0].id, 'b'); // tagged first, untagged last
assert.equal(firstDir('net'), -1);
assert.equal(firstDir('date'), -1);
assert.equal(firstDir('filename'), 1);
const names = { u1: 'Zed', u2: 'Alice' };
assert.equal(sortHands(rows, 'uploader', 1, names)[0].id, 'c');

// ---- paging, header select-all per page, shift ranges
const many = Array.from({ length: 250 }, (_, i) => ({ id: `h${i}` }));
assert.equal(pageCount(250), 3);
assert.equal(pageCount(0), 1);
assert.equal(page(many, 3).length, 50);
assert.equal(page(many, 2)[0].id, 'h100');
assert.deepEqual(pagerItems(5, 10), [1, 0, 4, 5, 6, 0, 10]);
assert.deepEqual(pagerItems(1, 2), [1, 2]);
const sel = new Set(['h0', 'h1']);
assert.equal(headerState(page(many, 1), sel), 'some');
assert.equal(headerState(page(many, 2), sel), 'none');
assert.equal(headerState(page(many, 1), new Set(page(many, 1).map(r => r.id))), 'all');
assert.deepEqual(rangeIds(['a', 'b', 'c', 'd'], 'd', 'b'), ['b', 'c', 'd']);
assert.deepEqual(rangeIds(['a', 'b'], 'zz', 'b'), ['b']);

// ---- prev / next across a page boundary and at both ends
const order = many.map(r => r.id);
assert.deepEqual(stepHand(order, 'h99', 1), { id: 'h100', page: 2 });
assert.deepEqual(stepHand(order, 'h100', -1), { id: 'h99', page: 1 });
assert.equal(stepHand(order, 'h0', -1), null);
assert.equal(stepHand(order, 'h249', 1), null);
assert.equal(PAGE_SIZE, 100);

// ---- the NOTE BOX: what SAVE sends
let init = noteInitial([{ tag: 'red', note: 'x' }, { tag: 'red', note: 'x' }]);
assert.deepEqual(init, { tag: 'red', note: 'x' });
assert.deepEqual(noteBody(['a', 'b'], init, undefined, 'x'), { ids: ['a', 'b'] });
assert.deepEqual(noteBody(['a', 'b'], init, undefined, ''), { ids: ['a', 'b'], note: '' });
assert.deepEqual(noteBody(['a', 'b'], init, null, 'x'), { ids: ['a', 'b'], tag: null });
init = noteInitial([{ tag: 'red', note: 'x' }, { tag: null, note: 'y' }]);
assert.deepEqual(init, { tag: undefined, note: null });
assert.deepEqual(noteBody(['a', 'b'], init, undefined, ''), { ids: ['a', 'b'] }); // mixed notes, left empty: untouched
assert.deepEqual(noteBody(['a', 'b'], init, 'blue', 'new'), { ids: ['a', 'b'], tag: 'blue', note: 'new' });

// ---- results: chronological order, sums, rake on won pots only
const res = [
  row('2', '2026/12/01 10:00:00', { net_cents: -4, allin_ev_cents: -4, rake_cents: 0 }),
  row('1', '2026/12/01 09:00:00', { net_cents: 10, allin_ev_cents: 6, rake_cents: 2 }),
  row('3', '2026/12/01 10:00:00', { net_cents: 2, allin_ev_cents: 2, bb_cents: 4, rake_cents: 4 }),
];
const s = resultSeries(res);
assert.deepEqual(s.rows.map(r => r.id), ['1', '2', '3']);
assert.deepEqual(s.net, [0, 5, 3, 3.5]);
assert.deepEqual(s.ev, [0, 3, 1, 1.5]);
const st = resultStats(res);
assert.equal(st.hands, 3);
assert.ok(Math.abs(st.net - 3.5) < 1e-9 && Math.abs(st.bb100 - 3.5 / 3 * 100) < 1e-9);
assert.equal(st.rake, 2); // 1 bb + 1 bb from the two won pots
assert.equal(dayRange({ day_first: '2026/11/30', day_last: '2026/12/01' }), '2026/11/30 – 2026/12/01');
assert.equal(dayRange({ day_first: '2026/11/30', day_last: '2026/11/30' }), '2026/11/30');

// ---- seat layout: Hero at the bottom, clockwise, no overlaps (n = 2..9)
for (let n = 2; n <= 9; n++) {
  for (let h = 0; h < n; h++) {
    const sl = seatSlots(n, h);
    assert.equal(sl[h].left, 50);
    assert.ok(sl[h].top > 80, `hero at the bottom, n=${n}`);
    if (n > 2) assert.ok(sl[(h + 1) % n].left < 50, `next seat clockwise (left of Hero), n=${n}`);
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const dx = (sl[i].left - sl[j].left) * 11.6, dy = (sl[i].top - sl[j].top) * 5.2; // percent → px in a 1160×520 table
      assert.ok(Math.hypot(dx, dy) > 70, `seats ${i} and ${j} overlap at n=${n}`);
    }
  }
}

// ---- replay steps
function checkMoney(d, steps) {
  const start = d.players.reduce((a, p) => a + p.stack_cents, 0) + (d.cash_drop_cents || 0);
  const fees = d.fees.rake_cents + d.fees.jackpot_cents + d.fees.other_cents;
  steps.forEach((s, i) => {
    const sum = s.players.reduce((a, p) => a + p.stack_cents + p.bet_cents, 0) + s.pot_before_street_cents;
    const want = s.kind === 'showdown' ? start - fees : start;
    assert.equal(sum, want, `money at step ${i} (${s.label})`);
    assert.equal(s.pot_cents, s.pot_before_street_cents + s.players.reduce((a, p) => a + p.bet_cents, 0));
  });
}
let steps = replaySteps(ALLIN);
// start + 8 actions + 1 uncalled + 3 deals + showdown
assert.equal(steps.length, 1 + 8 + 1 + 3 + 1);
checkMoney(ALLIN, steps);
const flop = steps.find(s => s.kind === 'deal' && s.street === 'flop');
assert.ok(flop.players.every(p => p.bet_cents === 0), 'bets clear when the flop is dealt');
assert.equal(flop.pot_cents, 446);
assert.deepEqual(flop.board, ['9s', '4h', '2c']);
const villain = 3;
assert.ok(steps.slice(0, -1).every(s => s.players.find(p => p.seat === villain).cards === null), 'shown cards only at showdown');
const last = steps[steps.length - 1];
assert.deepEqual(last.players.find(p => p.seat === villain).cards, ['Ac', 'Qs']);
assert.equal(last.players.find(p => p.seat === 2).won_cents, 437);
assert.equal(last.board.length, 5);
assert.equal(steps[0].players.find(p => p.seat === 2).bet_cents, 1);
assert.equal(steps[0].pot_cents, 3);
// Hero's first voluntary action (the 3-bet) is where the replayer opens
const st0 = replayStart(ALLIN, steps);
assert.equal(steps[st0].actor, 2);
assert.equal(steps[st0].action.kind, 'raise');
assert.equal(steps[st0].label, 'SB · RAISE 12');
const unc = steps.find(s => s.kind === 'uncalled');
assert.equal(unc.label, 'Uncalled 40 BB returned to BB');

steps = replaySteps(TURN_FOLD);
checkMoney(TURN_FOLD, steps);
assert.equal(steps.length, 1 + 7 + 1 + 2 + 1 + 3 + 1 + 1);
assert.ok(steps.find(s => s.kind === 'action' && s.label === 'BB · FOLD').players.find(p => p.seat === 3).folded);
// a preflop-only hand opens at step 0
assert.equal(replayStart({ ...TURN_FOLD, streets: TURN_FOLD.streets.slice(0, 1) }, steps), 0);

// a Cash Drop starts in the middle of the table and is counted in the money
const drop = { ...TURN_FOLD, cash_drop_cents: 20, pot_cents: TURN_FOLD.pot_cents + 20 };
drop.showdown = drop.showdown.map(x => (x.collected_cents ? { ...x, collected_cents: x.collected_cents + 20 } : x));
steps = replaySteps(drop);
checkMoney(drop, steps);
assert.equal(steps[0].pot_before_street_cents, 20);
assert.match(steps[0].label, /Cash Drop 10 BB/);

console.log('hand lab ok');
