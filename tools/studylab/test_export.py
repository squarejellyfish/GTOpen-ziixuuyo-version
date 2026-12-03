"""Study Lab exporter tests.

    python -I tools/studylab/test_export.py                 # synthetic unit checks
    STUDYLAB_SOURCE=<session dir> STUDYLAB_PROFILE=<profile dir> \
      python -I tools/studylab/test_export.py               # + real-session integration

The integration part exports into temporary folders only (never the live
data folder) and needs treys (work-local venv). No private data is stored
in this file.
"""
import hashlib
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import export_snapshot as ex  # noqa: E402
from pokerlab.solves import parse_config  # noqa: E402

SRC = os.environ.get('STUDYLAB_SOURCE')
PROFILE = os.environ.get('STUDYLAB_PROFILE')


class Units(unittest.TestCase):
    def test_player_mapping_is_an_involution(self):
        self.assertEqual(ex.gto_seat(0), 1)  # TexasSolver IP -> GTOpen IP (1)
        self.assertEqual(ex.gto_seat(1), 0)  # TexasSolver OOP -> GTOpen OOP (0)
        for p in (0, 1):
            self.assertEqual(ex.gto_seat(ex.gto_seat(p)), p)
        with self.assertRaises(ex.ExportError):
            ex.gto_seat(2)

    def test_stakes_from_hash_names(self):
        st = ex.stakes_from(['hands/2030-01-01_ 01-00_AM_$0.01_$0.02_#1000000001.png'])
        self.assertEqual((st['sb_cents'], st['bb_cents']), (1, 2))
        self.assertIsNone(ex.stakes_from(['hands/no-stake.png']))

    def test_timeline_cents_and_raise_to(self):
        # synthetic hand
        h = {'id': 'x', 'hero': 'KhQd', 'position': 'BTN/IP', 'hp': 0, 'pot': 12, 'stack': 200,
             'note': 'BTN opens, BB calls.', 'board': ['Kc', '8s', '4d', 'Jh', '2c'],
             'streets': [[[1, 'CHECK'], [0, 'BET', 4], [1, 'CALL']],
                         [[1, 'CHECK'], [0, 'BET', 10], [1, 'RAISE', 40], [0, 'CALL']],
                         [[1, 'BET', 150], [0, 'CALL']]]}
        sides = ex.seats(h)
        self.assertEqual(sides['hero']['gto_seat'], 1)
        self.assertEqual(sides['hero']['side'], 'IP')
        self.assertEqual(sides['villain']['seat'], 'BB')
        t = ex.timeline(h, sides)
        self.assertEqual([s['pot_start_cents'] for s in t], [12, 20, 100])
        self.assertEqual([s['stack_start_cents'] for s in t], [200, 196, 156])
        raise_ = t[1]['actions'][2]
        self.assertEqual((raise_['to_cents'], raise_['amount_cents'], raise_['seat']), (40, 40, 0))
        self.assertEqual(t[1]['actions'][3]['amount_cents'], 30)  # call costs 30c
        self.assertEqual(t[2]['actions'][1]['amount_cents'], 150)
        self.assertEqual(t[0]['actions'][1]['who'], 'hero')

    def test_foreign_token_matching(self):
        toks = ['1000000009', '8d8h', '88', 'J9']
        self.assertIsNone(ex.mentions('CHECK: 88.1%; BET 8.000000', toks), 'a percentage is not a hand')
        self.assertEqual(ex.mentions('88 has no displayed action', toks), '88')
        self.assertEqual(ex.mentions('J9o river calls', toks), 'J9')
        self.assertEqual(ex.mentions('see 1000000009', toks), '1000000009')
        self.assertIsNone(ex.mentions('KJ9 board', toks))

    def test_handoff_menu_mapping(self):
        cfg = parse_config(
            'set_pot 20\nset_effective_stack 180\nset_board Kc,8s,4d,Jh\nset_range_ip AA\nset_range_oop 2c2d:1e-07,KK\n'
            'set_bet_sizes ip,turn,bet,50.00000000,66.66666667\nset_bet_sizes ip,turn,donk,50\nset_bet_sizes ip,turn,allin\n'
            'set_bet_sizes oop,turn,bet,50\nset_bet_sizes oop,turn,raise,80\nset_bet_sizes oop,turn,allin\n'
            'set_bet_sizes oop,river,donk,50\nset_bet_sizes oop,river,bet,50\nset_allin_threshold 1.0\n'
            'dump_result /some/historical/path.json\n')
        roots = [{'dropped_by_texassolver': 1, 'dropped_weight': 1e-07}, {'dropped_by_texassolver': 0}]
        h = {'id': 'x', 'hero': 'KhQd', 'hp': 0, 'position': 'BTN/IP', 'note': 'BTN opens, BB calls.'}
        ho = ex.handoff(cfg, 'turn', cfg['board'], roots, {'bb_cents': 2}, None, h, ex.seats(h))
        self.assertTrue(ho['supported'])
        self.assertEqual((ho['starting_pot'], ho['effective_stack']), (10, 90))
        self.assertEqual(ho['range_oop'], '2c2d:1e-07,KK')
        self.assertEqual(ho['sizes']['ip'][1], {'bet': '50 66.66666667 a', 'raise': 'a', 'donk': ''})
        self.assertEqual(ho['sizes']['oop'][1], {'bet': '50 a', 'raise': '80 a', 'donk': ''})
        self.assertEqual(ho['sizes']['oop'][2], {'bet': '50', 'raise': '', 'donk': '50'})
        self.assertEqual(ho['sizes']['oop'][0], {'bet': '', 'raise': '', 'donk': ''})
        self.assertEqual(ho['allin_threshold_pct'], 100)
        self.assertEqual(ho['positions'], {'oop': 'BB', 'ip': 'BTN'})
        self.assertTrue(any('dropped 1 combos' in d for d in ho['differences']))
        self.assertNotIn('/some/historical', json.dumps(ho))
        multi = ex.handoff(cfg, 'turn', cfg['board'], roots, None, None, {**h, 'multiway_flop': True}, ex.seats(h))
        self.assertFalse(multi['supported'])

    def test_source_copies_are_checked_and_immutable(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / 'src').mkdir()
            (d / 'src' / 'a.txt').write_text('hello')
            good = hashlib.sha256(b'hello').hexdigest()
            m = {'a.txt': d / 'src' / 'a.txt'}
            hashes, _ = ex.copy_sources(m, d / 'out', [('a.txt', good)])
            self.assertEqual(hashes['a.txt'], good)
            self.assertEqual((d / 'out' / 'a.txt').read_bytes(), b'hello')
            with self.assertRaises(ex.ExportError):  # manifest mismatch
                ex.copy_sources(m, d / 'out2', [('a.txt', '0' * 64)])
            (d / 'src' / 'a.txt').write_text('changed')
            with self.assertRaises(ex.ExportError):  # existing copy is never overwritten
                ex.copy_sources(m, d / 'out', [('a.txt', None)])

    def test_original_session_schema_is_refused(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / 'session.json').write_text(json.dumps({'session_id': 's', 'hands': [{'path': 'h.png', 'sha256': '0' * 64}]}))
            with self.assertRaisesRegex(ex.ExportError, 'session_id'):
                ex.source_files(d)
            (d / 'session.json').write_text(json.dumps({'id': 's', 'hands': [{'path': 'h.png', 'sha256': '0' * 64}]}))
            with self.assertRaisesRegex(ex.ExportError, 'list of hand ids'):
                ex.source_files(d)

    def test_symlinks_and_escapes_refused(self):
        with tempfile.TemporaryDirectory() as d:
            d = Path(d)
            (d / 'sess').mkdir()
            (d / 'secret').write_text('x')
            os.symlink(d / 'secret', d / 'sess' / 'link.txt')
            with self.assertRaises(ex.ExportError):
                ex.check_inside(d / 'sess', 'link.txt')
            with self.assertRaises(ex.ExportError):
                ex.check_inside(d / 'sess', '../secret')
            with self.assertRaises(ex.ExportError):
                ex.check_inside(d / 'sess', str(d / 'secret'))


@unittest.skipUnless(SRC and ex.equity.AVAILABLE, 'set STUDYLAB_SOURCE and use a Python with treys')
class RealSession(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = Path(tempfile.mkdtemp(prefix='studylab-test-'))
        cls.a = cls.tmp / 'a'
        cls.b = cls.tmp / 'b'
        cls.res_a = ex.export_session(SRC, cls.a, profile_dir=PROFILE)
        cls.res_b = ex.export_session(SRC, cls.b, profile_dir=PROFILE)
        cls.meta = json.loads((Path(SRC) / 'session.json').read_text())
        cls.sid = cls.meta['id']
        cls.snap = cls.a / 'snapshot' / cls.sid

    @classmethod
    def tearDownClass(cls):
        for p in cls.tmp.rglob('*'):
            if p.is_file():
                os.chmod(p, 0o600)
        shutil.rmtree(cls.tmp)

    def test_integrity_manifest(self):
        srcdir = self.a / 'sources' / self.sid
        for f in self.meta['files']:
            copy = srcdir / f['path']
            self.assertEqual(ex.sha256(copy), f['sha256'], f['path'])
            self.assertEqual(copy.read_bytes(), (Path(SRC) / f['path']).read_bytes())
            self.assertFalse(os.access(copy, os.W_OK), 'source copies are read-only')
        lines = (srcdir / 'MANIFEST.sha256').read_text().splitlines()
        for ln in lines:
            sha, rel = ln.split('  ', 1)
            self.assertEqual(ex.sha256(srcdir / rel), sha)
        for h in self.meta['hands']:
            shot = self.snap / 'screenshots' / f'{h}.png'
            hand = json.loads((self.snap / 'hands' / f'{h}.json').read_text())
            self.assertEqual(ex.sha256(shot), hand['screenshot']['sha256'])
            self.assertIn('#', hand['screenshot']['original_name'])
            self.assertNotIn('#', hand['screenshot']['url'])

    def test_reproducible_and_incremental(self):
        fa = sorted(p.relative_to(self.a) for p in (self.a / 'snapshot').rglob('*') if p.is_file())
        fb = sorted(p.relative_to(self.b) for p in (self.b / 'snapshot').rglob('*') if p.is_file())
        self.assertEqual(fa, fb)
        for rel in fa:
            self.assertEqual((self.a / rel).read_bytes(), (self.b / rel).read_bytes(), str(rel))
        again = ex.export_session(SRC, self.a, profile_dir=PROFILE)
        self.assertTrue(again['skipped'], 'unchanged source + exporter version is skipped')

    def test_no_paths_or_foreign_hands_leak(self):
        report = (Path(SRC) / 'REPORT.md').read_text()
        tokens = ex.foreign_tokens(report, set(self.meta['hands']))
        self.assertTrue(tokens, 'the source report covers more hands than the fixture')
        for p in self.snap.rglob('*.json'):
            text = p.read_text()
            for bad in ('/Users/', '/home/', '/tmp', 'dump_result', 'C:\\\\', '.openclaw'):
                self.assertNotIn(bad, text, f'{bad} in {p.name}')
            if p.parent.name in ('hands',) or p.name == 'session.json':
                doc = json.loads(text)
                prose = json.dumps([doc.get('narrative_html'), doc.get('notes'), doc.get('headline')])
                self.assertIsNone(ex.mentions(prose, tokens), f'{p.name} narrative names a non-fixture hand')
        idx = json.loads((self.a / 'snapshot' / 'index.json').read_text())
        self.assertEqual([s['id'] for s in idx['sessions']], [self.sid])
        self.assertEqual(idx['sessions'][0]['hands'], len(self.meta['hands']))

    def test_seats_units_and_decisions(self):
        hands = json.loads((Path(SRC) / 'hands.json').read_text())
        for h in hands:
            if h['id'] not in self.meta['hands']:
                continue
            doc = json.loads((self.snap / 'hands' / f"{h['id']}.json").read_text())
            self.assertEqual(doc['hero']['gto_seat'], 1 - h['hp'])
            self.assertEqual(doc['hero']['combo'], h['hero'], 'exact suits preserved')
            self.assertEqual(doc['start'], {'pot_cents': h['pot'], 'stack_cents': h['stack']})
            for s in doc['streets']:
                if not s['solve']:
                    continue
                sol = json.loads((self.snap / 'solves' / f"{s['solve']}.json").read_text())
                summary = json.loads((Path(SRC) / 'outputs' / f"{h['id']}_summary.json").read_text())
                row = next(r for r in summary if r['street'] == s['street'])
                self.assertEqual(sol['config']['pot_cents'], row['pot_cents'])
                self.assertEqual(sol['board'], row['board'])
                for d, src in zip(s['decisions'], row['decisions']):
                    self.assertAlmostEqual(d['actual_frequency'], src['actual_frequency'], places=5)
                    node = sol['nodes'][d['node']]
                    self.assertEqual(node['actor'], doc['hero']['gto_seat'])
                    self.assertLess(d['tree_check_max_abs_diff'], 1e-4, 'summary matches the tree')
                root = sol['nodes']['']
                self.assertEqual(root['texas_player'], 1, 'TexasSolver OOP (1) acts first')
                self.assertEqual(root['actor'], 0, 'shown as GTOpen OOP (0)')
                for n in sol['nodes'].values():
                    eq = n.get('hero_equity')
                    if eq and eq['method'] != 'unavailable':
                        want = {3: 'monte_carlo', 4: 'exact_turn_enumeration', 5: 'exact_river'}[len(sol['board'])]
                        self.assertEqual(eq['method'], want)
                        if want == 'monte_carlo':
                            self.assertIn('samples', eq['label'])
                    if len(sol['board']) < 5 and 'range_equity' in n:
                        self.assertFalse(n['range_equity'][0]['available'])

    def test_missing_data_is_labelled(self):
        broken = self.tmp / 'broken'
        shutil.copytree(SRC, broken)
        for p in broken.rglob('*'):
            os.chmod(p, 0o700 if p.is_dir() else 0o600)
        meta = json.loads((broken / 'session.json').read_text())
        hid = meta['hands'][0]
        drop = {f'outputs/{hid}_flop.log'} | {f['path'] for f in meta['files'] if f['path'].endswith(f'#{hid}.png')}
        drop |= {f'inputs/{hid}_river.txt', f'outputs/{hid}_river.json', f'outputs/{hid}_river.log'}
        meta['files'] = [f for f in meta['files'] if f['path'] not in drop]
        meta['id'] = 'broken-copy'
        (broken / 'session.json').write_text(json.dumps(meta))
        for rel in drop:
            (broken / rel).unlink()
        out = self.tmp / 'c'
        ex.export_session(broken, out, profile_dir=PROFILE)
        doc = json.loads((out / 'snapshot' / 'broken-copy' / 'hands' / f'{hid}.json').read_text())
        self.assertIsNone(doc['screenshot'])
        river = next(s for s in doc['streets'] if s['street'] == 'river')
        self.assertIsNone(river['solve'])
        self.assertIn('No saved solve', river['unavailable'])
        flop = next(s for s in doc['streets'] if s['street'] == 'flop')
        self.assertTrue(flop['log_missing'])
        self.assertEqual(flop['status'], 'unknown')
        # a declared file whose bytes changed is refused outright
        f = meta['files'][-1]['path']
        with open(broken / f, 'ab') as fh:
            fh.write(b' ')
        with self.assertRaises(ex.ExportError):
            ex.export_session(broken, self.tmp / 'd', profile_dir=PROFILE)


if __name__ == '__main__':
    unittest.main(verbosity=2)
