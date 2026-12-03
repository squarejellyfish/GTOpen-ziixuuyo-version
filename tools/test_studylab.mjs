// Study Lab data layer checks (synthetic data; no private hands in the repo).
//   node tools/test_studylab.mjs
// With GTOPEN_STUDYLAB_DIR=<data dir> it also checks the real exported
// snapshot's handoffs (exact ranges, roots only, river != flop ranges).
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import {
  StudyStore, STALE, urls, chips, toBb, sideName, canon, displayCombo, classCombos,
  nodeKey, parentKey, handoffState, stagedSpot, spotRequestFromStage, exactRangeText, observedSizes,
} from '../web/js/study_data.js';

// ---- units, seats, combos
assert.equal(chips(11, 2), '11c · 5.5bb');
assert.equal(chips(180, 2), '180c · 90bb');
assert.equal(chips(150, null), '150c');
assert.equal(toBb(101, 2), 50.5);
assert.equal(sideName(0), 'OOP');
assert.equal(sideName(1), 'IP');
assert.equal(canon('KhQd'), 'KhQd');
assert.equal(canon('5h5c'), '5c5h');
assert.equal(displayCombo('5c5h'), '5h5c');
assert.equal(displayCombo('KhQd'), 'KhQd');
assert.equal(displayCombo('7h8h'), '8h7h');
assert.equal(classCombos('AA').length, 6);
assert.equal(classCombos('AKs').length, 4);
assert.equal(classCombos('AKo').length, 12);
assert.ok(classCombos('KQo').includes(canon('KhQd')), 'exact suits survive class expansion');
assert.equal(new Set(classCombos('AKo')).size, 12);
assert.equal(nodeKey([]), '');
assert.equal(nodeKey(['CHECK', 'BET 3.000000']), 'CHECK/BET 3.000000');
assert.equal(parentKey('CHECK/BET 3.000000'), 'CHECK');
assert.equal(parentKey('CHECK'), '');
assert.equal(parentKey(''), null);
assert.equal(urls.hand('s', 'a#b'), '/api/study/sessions/s/hands/a%23b', '# is URL-encoded');

// ---- store: GET only, /api/study only, stale responses dropped
{
  const calls = [];
  const resolvers = {};
  const fakeFetch = (url, opts) => {
    calls.push([opts.method, url]);
    return new Promise(res => { resolvers[url] = body => res({ ok: true, status: 200, json: async () => body }); });
  };
  const s = new StudyStore(fakeFetch);
  await assert.rejects(s.get('/api/spot'), /only \/api\/study/);
  const slow = s.latest('solve', urls.solve('x', 'h_flop'));
  const fast = s.latest('solve', urls.solve('x', 'h_turn'));
  resolvers[urls.solve('x', 'h_turn')]({ name: 'h_turn' });
  resolvers[urls.solve('x', 'h_flop')]({ name: 'h_flop' }); // late response for a street the user left
  assert.deepEqual(await fast, { name: 'h_turn' });
  assert.equal(await slow, STALE, 'a delayed response for a left node must not repaint');
  const pending = s.latest('hand', urls.hand('x', '1'));
  s.cancel('hand'); // user switched session while the hand loaded
  resolvers[urls.hand('x', '1')]({ id: '1' });
  assert.equal(await pending, STALE);
  // cached second read: no extra request
  const n = calls.length;
  assert.deepEqual(await s.latest('solve', urls.solve('x', 'h_turn')), { name: 'h_turn' });
  assert.equal(calls.length, n);
  assert.ok(calls.every(([m, u]) => m === 'GET' && u.startsWith('/api/study/')), 'Study Lab sends only GETs under /api/study/');
}
{
  // errors: a superseded failure is STALE; a failure is retried later
  let fail = true;
  const s = new StudyStore(async () => (fail ? { ok: false, status: 404 } : { ok: true, json: async () => ({ ok: 1 }) }));
  await assert.rejects(s.latest('a', urls.session('gone')), e => e.status === 404);
  fail = false;
  assert.deepEqual(await s.latest('a', urls.session('gone')), { ok: 1 });
}

// ---- handoff staging (synthetic turn solve: TexasSolver menus -> GTOpen syntax)
const exactOop = '2c2d:3.5e-07,AhKh:0.123456789,QQ:0.5';
const exactIp = 'AsAd,KcKd:0.000250000001';
const solve = {
  name: 'h1_turn', hand: 'h1', street: 'turn',
  nodes: { '': { type: 'action' }, CHECK: { type: 'action' } },
  handoff: {
    supported: true, street: 'turn', board: 'Kc8s4dJh', units: 'bb', bb_cents: 2,
    starting_pot: 10, effective_stack: 90, pot_cents: 20, stack_cents: 180,
    range_oop: exactOop, range_ip: exactIp, range_note: 'conditioned',
    positions: { oop: 'BB', ip: 'BTN' }, rake_pct: 0, rake_cap: 0,
    allin_threshold_pct: 100, add_allin: false,
    sizes: {
      oop: [{ bet: '', raise: '', donk: '' }, { bet: '50 a', raise: '80 a', donk: '' }, { bet: '50 a', raise: 'a', donk: '50 a' }],
      ip: [{ bet: '', raise: '', donk: '' }, { bet: '50 66.66666667 a', raise: 'a', donk: '' }, { bet: '50 a', raise: 'a', donk: '' }],
    },
    differences: ['engine'], source_menus: ['oop,turn,raise,80'],
    profile_preset: { label: 'Your sizing profile', bet_sizes_pct: { flop: [33, 50, 120], turn: [33, 50, 120], river: [50, 75, 100] }, include_allin: true },
  },
};
const hand = { id: 'h1', session: 's1', hero: { combo: 'KhQd', gto_seat: 1 } };
assert.deepEqual(handoffState(solve, ''), { enabled: true, reason: '' });
assert.equal(handoffState(solve, 'CHECK').enabled, false, 'mid-street nodes are not staged');
assert.match(handoffState(solve, 'CHECK').reason, /street root/);
assert.equal(handoffState(solve, 'NOPE').enabled, false);
assert.equal(handoffState(null, '').enabled, false);
assert.equal(handoffState({ ...solve, handoff: { supported: false, reason: 'Multiway pot' } }, '').reason, 'Multiway pot');

const st = stagedSpot(solve, hand);
const req = spotRequestFromStage(st);
assert.equal(req.board, 'Kc8s4dJh');
assert.deepEqual(st.board, ['Kc', '8s', '4d', 'Jh']);
assert.equal(req.starting_pot, 10);    // 20c pot at 2c/bb
assert.equal(req.effective_stack, 90); // 180c
assert.equal(req.range_oop, exactOop, 'exact weighted OOP range is sent verbatim');
assert.equal(req.range_ip, exactIp, 'exact weighted IP range is sent verbatim');
assert.equal(req.allin_threshold, 100);
assert.equal(req.oop[1].raise, '80 a', 'source raise menu preserved');
assert.equal(req.ip[1].bet, '50 66.66666667 a');
assert.equal(st.profile_used, false);
// profile preset: bets of the solved streets only, raises untouched, labelled
const sp = stagedSpot(solve, hand, { useProfile: true });
assert.equal(sp.sizes.ip[1].bet, '33 50 120 a');
assert.equal(sp.sizes.oop[2].bet, '50 75 100 a');
assert.equal(sp.sizes.oop[0].bet, '', 'streets before the root stay empty');
assert.equal(sp.sizes.oop[1].raise, '80 a');
assert.equal(sp.range_oop, exactOop);
assert.match(sp.differences[0], /sizing profile/);
assert.equal(solve.handoff.sizes.ip[1].bet, '50 66.66666667 a', 'staging never mutates the snapshot');
assert.throws(() => stagedSpot({ ...solve, handoff: { supported: false } }, hand));

// profile preset keeps the hand's observed bets outside the profile menus
{
  const timeline = [
    { street: 'flop', stack_start_cents: 180, actions: [{ seat: 0, kind: 'check' }, { seat: 1, kind: 'bet', amount_cents: 7, pot_before_cents: 20 }, { seat: 0, kind: 'call' }] },
    { street: 'turn', stack_start_cents: 173, actions: [{ seat: 0, kind: 'check' }, { seat: 1, kind: 'bet', amount_cents: 22, pot_before_cents: 34 }, { seat: 0, kind: 'raise', amount_cents: 70, to_cents: 70, pot_before_cents: 56 }, { seat: 1, kind: 'call' }] },
    { street: 'river', stack_start_cents: 103, actions: [{ seat: 0, kind: 'bet', amount_cents: 103, pot_before_cents: 174 }, { seat: 1, kind: 'call' }] },
  ];
  const obs = observedSizes({ timeline }, 'turn');
  assert.deepEqual(obs.map(o => [o.street, o.who, o.list, o.size]),
    [['turn', 'ip', 'bet', '64.71'], ['turn', 'oop', 'raise', null], ['river', 'oop', 'bet', 'a']]);
  const p = stagedSpot(solve, { ...hand, timeline }, { useProfile: true });
  assert.equal(p.sizes.ip[1].bet, '33 50 120 a 64.71', 'observed turn bet kept beside the profile sizes');
  assert.equal(p.sizes.oop[1].raise, '80 a', 'raise menus stay the source menus');
  assert.ok(p.differences.some(d => /Observed sizes kept.*64\.71/.test(d)) && p.differences.some(d => /Observed raises.*raise to 70c/.test(d)));
  // an OOP lead into the previous street's IP aggressor is a donk
  const donk = observedSizes({ timeline: [timeline[0], { street: 'turn', stack_start_cents: 173, actions: [{ seat: 0, kind: 'bet', amount_cents: 17, pot_before_cents: 34 }] }] }, 'flop');
  assert.equal(donk.find(o => o.street === 'turn').list, 'donk');
}

// exact text survives while the grid is untouched; any grid edit wins
assert.equal(exactRangeText({ text: exactOop, gridText: 'grid' }, 'grid'), exactOop);
assert.equal(exactRangeText({ text: exactOop, gridText: 'grid' }, 'grid,AA'), 'grid,AA');
assert.equal(exactRangeText(null, 'grid'), 'grid');

// ---- optional: the real exported snapshot
const dir = process.env.GTOPEN_STUDYLAB_DIR;
if (dir && existsSync(`${dir}/snapshot/index.json`)) {
  const idx = JSON.parse(readFileSync(`${dir}/snapshot/index.json`, 'utf8'));
  let checked = 0;
  for (const s of idx.sessions) {
    const sdir = `${dir}/snapshot/${s.id}`;
    const src = `${dir}/sources/${s.id}`;
    for (const f of readdirSync(`${sdir}/solves`)) {
      const sol = JSON.parse(readFileSync(`${sdir}/solves/${f}`, 'utf8'));
      const h = JSON.parse(readFileSync(`${sdir}/hands/${sol.hand}.json`, 'utf8'));
      const cfg = readFileSync(`${src}/inputs/${sol.name}.txt`, 'utf8');
      const line = k => cfg.split('\n').find(l => l.startsWith(k + ' ')).slice(k.length + 1).trim();
      assert.ok(handoffState(sol, '').enabled, `${f} root stageable`);
      for (const k of Object.keys(sol.nodes)) if (k) assert.equal(handoffState(sol, k).enabled, false);
      const r = spotRequestFromStage(stagedSpot(sol, h));
      assert.equal(r.range_oop, line('set_range_oop'), `${f} OOP range verbatim from its own config`);
      assert.equal(r.range_ip, line('set_range_ip'), `${f} IP range verbatim from its own config`);
      assert.equal(r.board, line('set_board').split(',').join(''));
      assert.equal(r.starting_pot * h.stakes.bb_cents, +line('set_pot'));
      assert.equal(r.effective_stack * h.stakes.bb_cents, +line('set_effective_stack'));
      if (sol.street === 'river') {
        const flop = readFileSync(`${src}/inputs/${sol.hand}_flop.txt`, 'utf8');
        assert.notEqual(r.range_oop, flop.split('\n').find(l => l.startsWith('set_range_oop ')).slice(14).trim(),
          'a river handoff never reuses unconditioned flop ranges');
      }
      checked++;
    }
  }
  console.log(`  real snapshot: ${checked} saved street roots staged exactly`);
}
console.log('Study Lab data layer checks passed.');
