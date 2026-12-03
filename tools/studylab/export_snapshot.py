#!/usr/bin/env python3
"""Study Lab snapshot exporter: historical study session -> read-only JSON.

    python3 tools/studylab/export_snapshot.py --source <session dir> --data <studylab dir> [--force]

<session dir> is one historical session folder (session.json with a SHA-256
file list, hands.json, REPORT.md, hands/*.png, inputs/*.txt, outputs/*). The
exporter never runs TexasSolver and never executes anything named in a config
(their `dump_result` lines hold historical absolute paths; they are dropped
from every exported field). It writes only under <studylab dir>:

  sources/<id>/...            byte-identical, read-only copies + MANIFEST.sha256
  snapshot/<id>/session.json  session overview, notes (with provenance)
  snapshot/<id>/hands/<hand>.json
  snapshot/<id>/solves/<hand>_<street>.json   every saved node, precomputed
  snapshot/<id>/screenshots/<hand>.png        byte-identical copy, served by id
  snapshot/index.json         every exported session (rebuilt from the folders)

Incremental and reproducible: output has no timestamps and fixed float
rounding, and a session whose source manifest and exporter version are
unchanged is skipped unless --force. Copied sources are immutable: a changed
source file under an existing copy is an error, never an overwrite.

Player indexing: TexasSolver uses 0 = IP, 1 = OOP. Every exported field uses
GTOpen's 0 = OOP, 1 = IP (`gto_seat()`); `texas_player` keeps the original.
Chips stay integer cents as recorded; `bb_cents` comes from the stake in the
screenshot file names ($0.01_$0.02 -> 2c big blind).
"""
import argparse
import hashlib
import json
import os
import re
import shutil
import stat
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from pokerlab import buckets, equity, md  # noqa: E402
from pokerlab.cards import ALL_CLASSES, canon, class_combos, combo_class, parse_range  # noqa: E402
from pokerlab.solves import STREETS, load_tree, split_action  # noqa: E402

EXPORTER_VERSION = 1
SAFE_ID = re.compile(r'^[A-Za-z0-9][A-Za-z0-9_.-]{0,80}$')
SOLVE_NAME = re.compile(r'^([A-Za-z0-9][A-Za-z0-9-]{0,60})_(flop|turn|river)$')
STAKE_RE = re.compile(r'\$(\d+(?:\.\d+)?)_\$(\d+(?:\.\d+)?)_#(\d+)\.png$')
UPSTREAM_DROP = 0.005
MC_SAMPLES = 20000
SEATS = ('UTG', 'HJ', 'CO', 'BTN', 'SB', 'BB')
FLAG_RULE = ('observed action < 15% and another action >= 75% '
             '(screening rule from the source REPORT.md; a review flag, not an EV grade)')
ENGINE = {'name': 'TexasSolver', 'commit': '6dfb65b',
          'label': 'Historical TexasSolver result (read-only evidence)'}


class ExportError(Exception):
    pass


# ---------------------------------------------------------------- utilities

def gto_seat(texas_player):
    """TexasSolver player (0 = IP, 1 = OOP) -> GTOpen seat (0 = OOP, 1 = IP).
    The map is its own inverse."""
    if texas_player not in (0, 1):
        raise ExportError(f'bad player {texas_player!r}')
    return 1 - texas_player


def r6(x):
    return float(f'{x:.6g}')


def sha256(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def dump(path, obj):
    path.parent.mkdir(parents=True, exist_ok=True)
    data = json.dumps(obj, sort_keys=True, ensure_ascii=False, separators=(',', ':'))
    tmp = path.with_suffix(path.suffix + '.tmp')
    tmp.write_text(data, encoding='utf-8')
    os.replace(tmp, path)


def fmt_size(x):
    """Source percent as written (33.33333333 stays 33.33333333)."""
    return f'{x:.10g}'


def chips_label(c):
    return f'{c:g}c'


# ---------------------------------------------------------- source handling

def source_files(src):
    """(relative path, expected sha or None) for every file the session
    declares, plus its metadata files. Symlinks and escapes are refused."""
    meta = json.loads((src / 'session.json').read_text())
    # Only the test-fixture schema is supported: {"id", "hands": [id, ...],
    # "files": [{path, sha256}]}. Original study sessions use "session_id"
    # and list hands as file/hash objects; they need a tested adapter first.
    if 'id' not in meta and 'session_id' in meta:
        raise ExportError('unsupported session schema ("session_id"): only the test-fixture schema with "id" is supported; original sessions need a tested adapter first')
    hands_field = meta.get('hands')
    if hands_field is not None and not (isinstance(hands_field, list) and all(isinstance(x, str) for x in hands_field)):
        raise ExportError('unsupported session schema: "hands" must be a list of hand ids (original sessions list file/hash objects; not supported yet)')
    sid = meta.get('id')
    if not isinstance(sid, str) or not SAFE_ID.match(sid):
        raise ExportError('session.json id is missing or unsafe')
    files = [('session.json', None), ('hands.json', None), ('REPORT.md', None)]
    for f in meta.get('files', []):
        files.append((f['path'], f['sha256']))
    for rel, _ in files:
        check_inside(src, rel)
    return meta, files


def check_inside(base, rel):
    """`base/rel` must be a regular file reached without symlinks or `..`."""
    if Path(rel).is_absolute() or '..' in Path(rel).parts:
        raise ExportError(f'unsafe source path {rel!r}')
    cur = Path(base)
    for part in Path(rel).parts:
        cur = cur / part
        if cur.is_symlink():
            raise ExportError(f'symlinked source file refused: {rel!r}')
    if not cur.is_file():
        raise ExportError(f'declared source file missing: {rel!r}')
    return cur


def copy_sources(srcmap, dest, files):
    """Byte-identical read-only copies; verify declared hashes before and
    after copying. `srcmap` maps each relative name to its source path.
    Returns ({rel: sha}, sha of MANIFEST.sha256)."""
    out = {}
    for rel, want in files:
        s = srcmap[rel]
        got = sha256(s)
        if want and got != want:
            raise ExportError(f'SHA-256 mismatch for {rel}: manifest {want}, file {got}')
        d = dest / rel
        if d.exists():
            if sha256(d) != got:
                raise ExportError(f'immutable source copy differs from source: {rel}')
        else:
            d.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(s, d)
            if sha256(d) != got:
                raise ExportError(f'copy verification failed for {rel}')
            os.chmod(d, stat.S_IRUSR | stat.S_IRGRP)
        out[rel] = got
    manifest = ''.join(f'{out[k]}  {k}\n' for k in sorted(out))
    mp = dest / 'MANIFEST.sha256'
    if mp.exists():
        if mp.read_text() != manifest:
            raise ExportError('existing MANIFEST.sha256 differs; source copies are immutable')
    else:
        mp.write_text(manifest)
        os.chmod(mp, stat.S_IRUSR | stat.S_IRGRP)
    return out, hashlib.sha256(manifest.encode()).hexdigest()


# ------------------------------------------------------------- narrative

def report_sections(text):
    """Split REPORT.md: {'intro': [...lines], 'hands': {id: str}, 'sections': {title: str}}."""
    hands, sections = {}, {}
    intro = []
    cur_hand, cur_sec = None, None
    for line in text.splitlines():
        m = re.match(r'^###\s+(\d{6,})\b', line)
        if m:
            cur_hand, cur_sec = m.group(1), None
            hands[cur_hand] = [line]
            continue
        m = re.match(r'^##\s+(.*)$', line)
        if m:
            cur_hand, cur_sec = None, m.group(1).strip()
            sections[cur_sec] = []
            continue
        if line.strip().startswith('<a id='):
            continue
        if cur_hand:
            hands[cur_hand].append(line)
        elif cur_sec:
            sections[cur_sec].append(line)
        else:
            intro.append(line)
    return {'intro': intro, 'hands': {k: '\n'.join(v).strip() for k, v in hands.items()},
            'sections': {k: v for k, v in sections.items()}}


def foreign_tokens(report, fixture_ids):
    """Hand ids and hero cards of report hands that are NOT in this fixture."""
    toks = set()
    for m in re.finditer(r'^\|\s*(\d{6,})\s*\|\s*([2-9TJQKA][cdhs][2-9TJQKA][cdhs])\s*\|', report, re.M):
        hid, combo = m.groups()
        if hid in fixture_ids:
            continue
        hi, lo = sorted([combo[0], combo[2]], key='23456789TJQKA'.index, reverse=True)
        toks |= {hid, combo, hi + lo}
    for m in re.finditer(r'^###\s+(\d{6,})\b', report, re.M):
        if m.group(1) not in fixture_ids:
            toks.add(m.group(1))
    return sorted(toks)


def mentions(text, tokens):
    for t in tokens:
        if re.search(r'(?<![\w.])' + re.escape(t) + r'(?:[so])?(?![\w%]|\.\d)', text):
            return t
    return None


SESSION_COUNT = re.compile(r'\b\d+/\d+\b|\bof \d+\b|\ball \d+\b|\b\d+ (?:street solves|hands|heads-up)\b', re.I)


def session_notes(rep, tokens):
    """Copy only report-level notes that describe this fixture's hands: a
    bullet/paragraph is dropped when it names a non-fixture hand or quotes a
    count for the whole source session. Each kept note records its source."""
    blocks = []
    lead = [ln for ln in rep['intro'] if ln.strip() and not ln.startswith('# ')]
    for i, ln in enumerate(lead):
        blocks.append(('intro', i, ln))
    for title in ('Assumptions and audit trail', 'Sources', 'Practical takeaways'):
        lines = rep['sections'].get(title, [])
        n = 0
        for ln in lines:
            if re.match(r'^\s*(?:[-*]|\d+\.)\s+', ln):
                n += 1
                blocks.append((title, n, re.sub(r'^\s*(?:[-*]|\d+\.)\s+', '- ', ln)))
    for title in ('Conditional review flags', 'Coverage and numerical convergence'):
        n = 0
        for ln in rep['sections'].get(title, []):
            if ln.strip() and not ln.startswith('|'):
                n += 1
                blocks.append((title, n, ln))
    kept, dropped = [], []
    for sec, idx, text in blocks:
        why = mentions(text, tokens)
        if not why and SESSION_COUNT.search(text):
            why = 'session-wide count'
        prov = f'REPORT.md § {sec}' + (f', item {idx}' if sec != 'intro' else ', header line')
        if why:
            dropped.append({'source': prov, 'reason': f'not about this fixture ({why if why == "session-wide count" else "names a non-fixture hand"})'})
            continue
        kept.append({'html': md.render(text, None), 'source': prov})
    return kept, dropped


# ------------------------------------------------------------ hand model

def stakes_from(names):
    for n in names:
        m = STAKE_RE.search(n)
        if m:
            sb, bb = (round(float(x) * 100) for x in m.groups()[:2])
            return {'sb_cents': sb, 'bb_cents': bb, 'source': 'screenshot file name'}
    return None


def villain_seat(h, hero_seat):
    """The heads-up opponent's seat, read from the hand's own transcription
    note: the first non-hero seat that calls/opens/bets/raises there
    ('Open to 4c, BB calls.' -> BB). None when the note does not say."""
    for m in re.finditer(r'\b(' + '|'.join(SEATS) + r')\s+(?:calls|defends|opens|bets|raises|3-bets|shoves)\b', h.get('note') or ''):
        if m.group(1) != hero_seat:
            return m.group(1)
    return None


def seats(h):
    pos = h.get('position', '')
    hero_seat, _, side = pos.partition('/')
    vseat = villain_seat(h, hero_seat)
    villain = vseat or 'Villain'
    hp = h['hp']
    return {
        'hero': {'combo': h['hero'], 'seat': hero_seat or 'Hero', 'gto_seat': gto_seat(hp),
                 'side': 'OOP' if gto_seat(hp) == 0 else 'IP', 'texas_player': hp},
        'villain': {'seat': villain, 'gto_seat': 1 - gto_seat(hp),
                    'side': 'IP' if gto_seat(hp) == 0 else 'OOP', 'texas_player': 1 - hp,
                    'shown': h.get('villain'),
                    'seat_source': "parsed from the hand's transcription note" if vseat else 'not stated in the note'},
    }


def timeline(h, sides):
    """Recorded actions per street with pot accounting in cents.
    hands.json: [texas_player, kind, amount]; BET x = bet x, RAISE x = raise
    TO x (street total), CALL matches."""
    pot = h['pot']
    stack = h['stack']
    out = []
    names = {sides['hero']['gto_seat']: ('hero', sides['hero']['seat']),
             sides['villain']['gto_seat']: ('villain', sides['villain']['seat'])}
    for si, acts in enumerate(h['streets']):
        commit = [0, 0]
        n_board = 3 + si
        rows = []
        for a in acts:
            tp, kind = a[0], a[1]
            g = gto_seat(tp)
            before = pot + commit[0] + commit[1]
            row = {'seat': g, 'side': 'OOP' if g == 0 else 'IP', 'who': names[g][0],
                   'position': names[g][1], 'kind': kind.lower(), 'pot_before_cents': before}
            if kind == 'BET':
                commit[g] = a[2]
                row.update(amount_cents=a[2], to_cents=a[2],
                           label=f'Bet {chips_label(a[2])} ({100 * a[2] / before:.0f}% pot)')
            elif kind == 'RAISE':
                add = a[2] - commit[g]
                commit[g] = a[2]
                row.update(amount_cents=add, to_cents=a[2], label=f'Raise to {chips_label(a[2])}')
            elif kind == 'CALL':
                add = commit[1 - g] - commit[g]
                commit[g] = commit[1 - g]
                row.update(amount_cents=add, to_cents=commit[g], label=f'Call {chips_label(add)}')
            else:
                row['label'] = kind.capitalize()
            rows.append(row)
        out.append({'street': STREETS[si], 'board': h['board'][:n_board], 'pot_start_cents': pot,
                    'stack_start_cents': stack, 'actions': rows})
        pot += commit[0] + commit[1]
        stack -= max(commit)
    return out


def observed_path(tree, h, street):
    """Hand's transcribed actions on this street mapped onto tree actions
    (former Lab adapter). RAISE in hands.json is raise-TO; in the tree it
    adds chips, so the target subtracts the actor's street commit."""
    si = STREETS.index(street)
    if si >= len(h['streets']):
        return None
    node = tree.tree
    commits = {0: 0, 1: 0}
    path = []
    for act in h['streets'][si]:
        if node is None or node.get('node_type') != 'action_node' or node['player'] != act[0]:
            return path or None
        kind = act[1]
        matches = [a for a in node['actions'] if a.startswith(kind)]
        if len(act) > 2:
            target = act[2] - commits[act[0]] if kind == 'RAISE' else act[2]
            matches = [a for a in matches if abs(split_action(a)[1] - target) < .011]
        if len(matches) != 1:
            return path or None
        a = matches[0]
        path.append(a)
        if kind in ('BET', 'RAISE'):
            commits[act[0]] = act[2]
        elif kind == 'CALL':
            commits[act[0]] = commits[1 - act[0]]
        node = node.get('childrens', {}).get(a)
    return path


def screening_flag(strategy, observed):
    if not strategy or observed not in strategy:
        return None
    best = max(strategy.items(), key=lambda kv: kv[1])
    if strategy[observed] < 0.15 and best[1] >= 0.75 and best[0] != observed:
        return {'preferred': best[0], 'preferred_freq': best[1], 'observed_freq': strategy[observed]}
    return None


# ----------------------------------------------------------- solve export

class Classifier:
    def __init__(self):
        self.fn = buckets.treys_class_fn()
        if self.fn is None:
            raise ExportError('treys is required (use the work-local venv)')
        self.cache = {}

    def __call__(self, combo, board):
        key = (combo, tuple(board))
        if key not in self.cache:
            self.cache[key] = buckets.classify(combo, board, self.fn)
        return self.cache[key]


MADE_KEYS = [k for k, _, _ in buckets.MADE]
DRAW_KEYS = [k for k, _ in buckets.DRAWS]
GROUP_KEYS = [k for k, _, _ in buckets.STUDY_GROUPS]


def action_view(a, commits, actor, pot_before):
    kind, amount = split_action(a)
    d = {'name': a, 'kind': kind.lower()}
    if kind == 'BET':
        d.update(amount_cents=r6(amount), to_cents=r6(commits[actor] + amount),
                 pct_pot=r6(100 * amount / pot_before) if pot_before else None,
                 label=f'Bet {amount:g}c ({100 * amount / pot_before:.0f}%)')
    elif kind == 'RAISE':
        to = commits[actor] + amount
        d.update(amount_cents=r6(amount), to_cents=r6(to), label=f'Raise to {to:g}c')
    elif kind == 'CALL':
        d.update(amount_cents=r6(commits[1 - actor] - commits[actor]),
                 label=f'Call {commits[1 - actor] - commits[actor]:g}c')
    else:
        d['label'] = kind.capitalize()
    return d


def bucket_view(weights, table, board, n, classify):
    out = {'made': {}, 'draw': {}, 'group': {}}
    for c, w in sorted(weights.items()):
        if w <= 1e-12:
            continue
        m, dr = classify(c, board)
        g = buckets.study_group(m, dr)
        probs = table.get(c) if table is not None else None
        for coll, key in (('made', m), ('draw', dr), ('group', g)):
            t = out[coll].setdefault(key, [0.0, 0] + [0.0] * n)
            t[0] += w
            t[1] += 1
            if probs:
                for i, p in enumerate(probs):
                    t[2 + i] += w * p
    for coll in out.values():
        for t in coll.values():
            t[2:] = [r6(x / t[0]) for x in t[2:]] if t[0] > 0 else t[2:]
            t[0] = r6(t[0])
    return out


def class_cells(weights, table, n):
    cells = {}
    for c, w in weights.items():
        if w <= 1e-12:
            continue
        cl = combo_class(c)
        t = cells.setdefault(cl, [0.0] + [0.0] * n)
        t[0] += w
        probs = table.get(c) if table is not None else None
        if probs:
            for i, p in enumerate(probs):
                t[1 + i] += w * p
    for t in cells.values():
        t[1:] = [r6(x / t[0]) for x in t[1:]]
        t[0] = r6(t[0])
    return cells


EQ_LABEL = {'exact_river': 'Exact (river showdown vs the opponent range)',
            'exact_turn_enumeration': 'Exact (every river card enumerated)',
            'monte_carlo': 'Monte Carlo estimate'}


def hero_equity(hero, board, opp, seed_key):
    res = equity.combo_equity(hero, board, opp, samples=MC_SAMPLES, seed_key=seed_key)
    if res.get('method') == 'none':
        return {'method': 'unavailable', 'label': 'Unavailable', 'reason': res['reason']}
    out = {k: (r6(v) if isinstance(v, float) else v) for k, v in res.items() if k != 'seed'}
    out['label'] = EQ_LABEL[res['method']]
    if res['method'] == 'monte_carlo':
        out['label'] += f" · {res['samples']:,} samples · ±{100 * res['std_error']:.2f} pts (1 s.e.)"
    return out


def range_equity_view(weights, board):
    """River: exact per-combo equity of each player vs the other's reach."""
    out = []
    for g in (0, 1):
        mine = {c: w for c, w in weights[g].items() if w > 1e-12}
        opp = weights[1 - g]
        if not mine or sum(opp.values()) <= 0:
            out.append({'available': False, 'reason': 'one range has no reach at this node'})
            continue
        eqs = equity.river_range_equities(mine, opp, board)
        cells, bins = {}, [0.0] * 10
        own = joint = jeq = 0.0
        curve = []
        for c in sorted(eqs):
            e, mass = eqs[c]
            w = mine[c]
            cl = combo_class(c)
            a = cells.setdefault(cl, [0.0, 0.0])
            a[0] += w * mass * e
            a[1] += w * mass
            bins[min(int(e * 10), 9)] += w
            own += w
            joint += w * mass
            jeq += w * mass * e
            curve.append((e, w))
        curve.sort()
        out.append({'available': True, 'method': 'exact_river',
                    'label': 'Exact river equity vs the opponent range at this node (card removal applied)',
                    'range_equity': r6(jeq / joint) if joint else None,
                    'bins': [r6(b / own) for b in bins] if own else bins,
                    'curve': [[r6(e), r6(w)] for e, w in curve],
                    'cells': {k: r6(v[0] / v[1]) for k, v in sorted(cells.items()) if v[1] > 0}})
    return out


def export_solve(src, name, h, sides, classify, stakes, profile):
    variant, street = SOLVE_NAME.match(name).groups()
    cfgp, outp, logp = src / 'inputs' / f'{name}.txt', src / 'outputs' / f'{name}.json', src / 'outputs' / f'{name}.log'
    tree = load_tree(cfgp, outp, logp, {})
    cfg = tree.cfg
    board = tree.board
    hero = canon(h['hero'])
    hero_t = h['hp']
    obs = observed_path(tree, h, street) or []
    obs_keys = {'/'.join(obs[:i]) for i in range(len(obs) + 1)}
    nodes = {}

    def visit(path):
        view, walk, table = tree.node_view(path, None)
        key = '/'.join(path)
        raw = walk['node']['actions'] if view['node_type'] == 'action' else []
        n_act = len(raw)
        actor_t = view.get('actor')
        commits = [r6(view['commits']['1']), r6(view['commits']['0'])]  # [OOP, IP] cents
        node = {'path': path, 'type': view['node_type'], 'pot_cents': r6(view['pot_now']),
                'commits_cents': commits, 'on_observed_line': key in obs_keys,
                'observed_action': obs[len(path)] if key in obs_keys and len(path) < len(obs) else None}
        if view.get('missing_strategy', {}).get(0) or view.get('missing_strategy', {}).get(1):
            node['missing_strategy'] = {str(gto_seat(int(k))): v for k, v in view['missing_strategy'].items()}
        weights = {gto_seat(p): walk['weights'][p] for p in (0, 1)}
        if view['node_type'] == 'action':
            actor = gto_seat(actor_t)
            node['actor'] = actor
            node['texas_player'] = actor_t
            cm = {0: view['commits']['0'], 1: view['commits']['1']}
            node['actions'] = [action_view(a, cm, actor_t, view['pot_now']) for a in raw]
            node['children'] = ['/'.join(path + [a]) for a in raw]
            if view.get('facing'):
                node['facing'] = {k: r6(v) for k, v in view['facing'].items()}
            node['freq'] = [r6(x) for x in view['ranges'][str(actor_t)]['action_freq']]
            node['strategy'] = {c: [r6(p) for p in table[c]] for c in sorted(table) if weights[actor].get(c, 0) > 1e-12}
        node['ranges'] = []
        node['buckets'] = []
        for g in (0, 1):
            acting = node.get('actor') == g
            tab = table if acting else None
            nn = n_act if acting else 0
            tot = sum(w for w in weights[g].values() if w > 1e-12)
            node['ranges'].append({'total': r6(tot), 'combos': sum(1 for w in weights[g].values() if w > 1e-9),
                                   'cells': class_cells(weights[g], tab, nn),
                                   'reach': {c: r6(w) for c, w in sorted(weights[g].items()) if w > 1e-12}})
            node['buckets'].append(bucket_view(weights[g], tab, board, nn, classify))
        if view['node_type'] != 'fold':
            hg = gto_seat(hero_t)
            eq = hero_equity(hero, board, weights[1 - hg], f'{name}|{key}|{hg}')
            eq['own_reach'] = r6(weights[hg].get(hero, 0.0))
            node['hero_equity'] = eq
            if len(board) == 5:
                node['range_equity'] = range_equity_view(weights, board)
            else:
                node['range_equity'] = [{'available': False, 'reason': 'Whole-range equity is exported exactly on river nodes only; turn and flop nodes show the hero combo equity (exact turn enumeration / labelled flop Monte Carlo).'}] * 2
        if node.get('actor') == gto_seat(hero_t) and hero in (table or {}):
            node['hero_strategy'] = [r6(p) for p in table[hero]]
        nodes[key] = node
        for a in raw:
            visit(path + [a])

    visit([])

    summary = None
    sp = src / 'outputs' / f'{variant}_summary.json'
    if sp.is_file():
        rows = json.loads(sp.read_text())
        summary = next((r for r in rows if r.get('street') == street), None)
    decisions = []
    hero_nodes = [('/'.join(obs[:i]), obs[i]) for i in range(len(obs))
                  if nodes['/'.join(obs[:i])].get('actor') == gto_seat(hero_t)]
    for i, d in enumerate((summary or {}).get('decisions', [])):
        key, act = hero_nodes[i] if i < len(hero_nodes) else (None, None)
        check = None
        if key is not None and act == d['line_action']:
            n = nodes[key]
            mine = dict(zip([a['name'] for a in n['actions']], n.get('hero_strategy') or []))
            check = max(abs(mine.get(k, 0) - v) for k, v in d['strategy'].items()) if mine else None
        decisions.append({'node': key, 'line_action': d['line_action'],
                          'strategy': {k: r6(v) for k, v in d['strategy'].items()},
                          'actual_frequency': r6(d['actual_frequency']),
                          'range_action_frequency': r6(d['range_action_frequency']),
                          'flag': screening_flag(d['strategy'], d['line_action']),
                          'tree_check_max_abs_diff': r6(check) if check is not None else None,
                          'source': f'outputs/{variant}_summary.json'})

    conv = tree.convergence
    legal = {}
    bset = set(board)
    for cl in ALL_CLASSES:
        legal[cl] = sum(1 for c in class_combos(cl) if c[:2] not in bset and c[2:] not in bset)

    def root_info(txt):
        all_w = parse_range(txt, board, drop_upstream=False)
        kept = parse_range(txt, board, drop_upstream=True)
        return {'text': txt, 'combos': len(all_w), 'weight': r6(sum(all_w.values())),
                'dropped_by_texassolver': len(all_w) - len(kept),
                'dropped_weight': r6(sum(w for c, w in all_w.items() if c not in kept)),
                'exact_combo_weights': bool(re.search(r'[2-9TJQKA][cdhs][2-9TJQKA][cdhs]', txt))}
    roots = [root_info(cfg['range_oop']), root_info(cfg['range_ip'])]
    conditioned = street != 'flop'
    menus = [b for b in cfg['bet_sizes']]
    out = {
        'name': name, 'hand': variant, 'street': street, 'board': board, 'engine': ENGINE,
        'config': {'pot_cents': cfg['pot'], 'stack_cents': cfg['stack'], 'accuracy_pct': cfg.get('accuracy'),
                   'max_iteration': cfg.get('max_iteration'), 'threads': cfg.get('threads'),
                   'isomorphism': cfg.get('isomorphism'), 'allin_threshold': cfg.get('allin_threshold'),
                   'dump_rounds': cfg.get('dump_rounds'), 'raise_limit': 'engine default (not set in config)',
                   'rake': 'none (not modeled)', 'menus': menus,
                   'source': f'inputs/{name}.txt (historical output-path line omitted)'},
        'convergence': {'series': [{'iteration': s['iteration'], 'pct': r6(s['exploitability_pct'])} for s in conv['series']],
                        'target_pct': conv['target_pct'], 'max_iteration': conv['max_iteration'],
                        'status': conv['status'], 'last': ({'iteration': conv['last']['iteration'], 'pct': r6(conv['last']['exploitability_pct'])} if conv['last'] else None),
                        'definition': 'TexasSolver "Total exploitability" from the solve log, percent of the starting pot of this street; last scheduled check, not a final-iteration certificate.',
                        'source': f'outputs/{name}.log',
                        'summary_pct': r6(summary['reported_exploitability_percent']) if summary else None},
        'roots': roots,
        'range_model': ('Conditioned on the previous streets\' modeled actions with a tiny action-likelihood floor (sequential re-solve, not one full-tree equilibrium).'
                        if conditioned else 'Analyst-selected illustrative preflop ranges (not solved preflop charts; did not use shown cards).'),
        'legal': legal, 'nodes': nodes, 'observed_path': obs, 'decisions': decisions,
        'bucket_defs': {'made': buckets.MADE, 'draw': buckets.DRAWS, 'group': buckets.STUDY_GROUPS},
        'handoff': handoff(cfg, street, board, roots, stakes, profile, h, sides),
    }
    return out


def handoff(cfg, street, board, roots, stakes, profile, h, sides):
    """'Open in GTOpen' staging for this solve's street root: exact board, pot,
    stack, both config ranges VERBATIM, and the source menus in GTOpen size
    syntax. Mid-street nodes are not offered (GTOpen Setup starts at a street
    root). Multiway or incomplete inputs disable it."""
    if h.get('multiway_flop'):
        return {'supported': False, 'reason': 'Multiway pot: GTOpen postflop is heads-up only. No prior is invented.'}
    if not cfg.get('range_oop') or not cfg.get('range_ip') or len(board) not in (3, 4, 5):
        return {'supported': False, 'reason': 'Saved config lacks a board or a range.'}
    bb = stakes['bb_cents'] if stakes else None
    root_i = STREETS.index(street)
    menu = {}
    for b in cfg['bet_sizes']:
        menu.setdefault((b['player'], b['street'], b['type']), []).extend(b['sizes'] if b['type'] != 'allin' else ['a'])
    sizes = {}
    notes = []
    for who in ('oop', 'ip'):
        rows = []
        for si, st in enumerate(STREETS):
            if si < root_i:
                rows.append({'bet': '', 'raise': '', 'donk': ''})
                continue
            allin = ['a'] if (who, st, 'allin') in menu else []
            bet = [fmt_size(x) for x in menu.get((who, st, 'bet'), [])] + allin
            raise_ = [fmt_size(x) for x in menu.get((who, st, 'raise'), [])] + allin
            donk = [fmt_size(x) for x in menu.get((who, st, 'donk'), [])] + allin if who == 'oop' and si > root_i else []
            rows.append({'bet': ' '.join(bet), 'raise': ' '.join(raise_), 'donk': ' '.join(donk)})
        sizes[who] = rows
    if any(k[0] == 'ip' and k[2] == 'donk' for k in menu):
        notes.append('Source IP "donk" menus are not staged: GTOpen has no IP donk (an IP lead is an ordinary bet).')
    if any(k[0] == 'oop' and k[2] == 'donk' and STREETS.index(k[1]) == root_i for k in menu):
        notes.append(f'Source OOP {street} donk menu is not staged: nobody can donk on the root street in GTOpen.')
    if any(k[2] == 'allin' for k in menu):
        notes.append('Source "allin" per street is staged as an explicit "a" in that street\'s bet/raise (and donk) lists; GTOpen "add all-in" stays off.')
    no_raise = [f'{w.upper()} {s}' for w in ('oop', 'ip') for si, s in enumerate(STREETS) if si >= root_i and (w, s, 'raise') not in menu]
    if no_raise:
        notes.append('No raise sizes in the source for ' + ', '.join(no_raise) + ': raises there are all-in only, in both engines.')
    dropped = [(seat, r) for seat, r in zip(('OOP', 'IP'), roots) if r['dropped_by_texassolver']]
    for seat, r in dropped:
        notes.append(f'{seat} range: TexasSolver dropped {r["dropped_by_texassolver"]} combos with weight ≤ {UPSTREAM_DROP} '
                     f'({r["dropped_weight"]:g} combos of weight); GTOpen receives the exact text and keeps them.')
    thr = cfg.get('allin_threshold')
    unit = (lambda c: c / bb) if bb else (lambda c: c)
    return {
        'supported': True,
        'street': street, 'board': ''.join(board),
        'units': 'bb' if bb else 'cents', 'bb_cents': bb,
        'starting_pot': unit(cfg['pot']), 'effective_stack': unit(cfg['stack']),
        'pot_cents': cfg['pot'], 'stack_cents': cfg['stack'],
        'range_oop': cfg['range_oop'], 'range_ip': cfg['range_ip'],
        'range_note': roots and ('Conditioned turn/river input ranges from the saved config, exact per-combo weights.'
                                 if street != 'flop' else 'Saved flop input ranges (analyst-selected preflop priors).'),
        'positions': {'oop': sides['hero']['seat'] if sides['hero']['gto_seat'] == 0 else sides['villain']['seat'],
                      'ip': sides['hero']['seat'] if sides['hero']['gto_seat'] == 1 else sides['villain']['seat']},
        'rake_pct': 0, 'rake_cap': 0,
        'allin_threshold_pct': 100 * thr if thr is not None else 100,
        'add_allin': False,
        'sizes': sizes,
        'differences': [
            'Engine: new solves run in native GTOpen; the archived TexasSolver result is not reused, relabelled or overwritten.',
            f'Convergence: TexasSolver target {cfg.get("accuracy")}% of pot, ≤{cfg.get("max_iteration")} iterations. GTOpen Solve uses its own target and iteration fields (unchanged).',
            f'All-in threshold: the source used TexasSolver set_allin_threshold {thr}; Setup gets GTOpen\'s {100 * thr if thr is not None else 100:g}% (a size that would commit at least that share of the remaining stack becomes all-in). The two engines apply their thresholds with their own rules, so near-stack sizes and which bets merge into all-in can differ: the staged tree is not guaranteed to be the archived tree.',
            'Raise cap: the source config sets no raise limit, so TexasSolver used its built-in default; GTOpen Setup always sends max_raises 10. Deep re-raise lines can therefore exist in one tree and not the other.',
            'Rake: none in the source; staged as 0%.',
            'Bet amounts: TexasSolver rounds bet sizes to whole chips (cents), so archived bet labels can differ from the menu percent (e.g. a 50% bet shown as 53%); GTOpen bets the exact fraction of the pot. Compare root action menus after BUILD TREE before reading results side by side.',
            f'Chips: source integer cents; staged in big blinds ({bb}c = 1bb).' if bb else 'Chips: source integer cents; staged in cents (stake unknown).',
        ] + notes,
        'source_menus': [f"{b['player']},{b['street']},{b['type']}" + (',' + ','.join(fmt_size(x) for x in b['sizes']) if b['sizes'] else '') for b in cfg['bet_sizes']],
        'profile_preset': profile,
    }


# ------------------------------------------------------------- top level

def export_session(src, data, force=False, profile_dir=None):
    src = Path(src)
    meta, files = source_files(src)
    sid = meta['id']
    srcmap = {rel: src / rel for rel, _ in files}
    # the user's profile files live outside the session: copied under _profile/
    if profile_dir:
        for n in ('opening-ranges.json', 'bet-sizing.json'):
            if (Path(profile_dir) / n).is_file():
                files.append((f'_profile/{n}', None))
                srcmap[f'_profile/{n}'] = check_inside(profile_dir, n)
    data = Path(data)
    sdir = data / 'snapshot' / sid
    sources = data / 'sources' / sid
    hashes, manifest_sha = copy_sources(srcmap, sources, files)
    marker = sdir / 'export.json'
    stamp = {'exporter_version': EXPORTER_VERSION, 'source_manifest_sha256': manifest_sha}
    if not force and marker.is_file() and json.loads(marker.read_text()) == stamp:
        write_index(data)
        return {'session': sid, 'skipped': True}

    hands = json.loads((src / 'hands.json').read_text())
    fixture_ids = set(meta.get('hands') or [h['id'] for h in hands])
    hands = [h for h in hands if h['id'] in fixture_ids]
    report = (src / 'REPORT.md').read_text()
    rep = report_sections(report)
    tokens = foreign_tokens(report, fixture_ids)
    pngs = sorted(rel for rel, _ in files if rel.startswith('hands/') and rel.endswith('.png'))
    stakes = stakes_from(pngs)
    profile = None
    if profile_dir and (Path(profile_dir) / 'bet-sizing.json').is_file():
        bs = json.loads((Path(profile_dir) / 'bet-sizing.json').read_text())
        profile = {'label': f'Your sizing profile ({bs.get("observed")}) — a future GTOpen preset, not the archived solve\'s menu',
                   'bet_sizes_pct': bs.get('bet_sizes_pct'), 'include_allin': bs.get('include_allin'),
                   'scope': bs.get('scope'), 'river_100_plus': bs.get('river_100_plus'),
                   'historical_results': bs.get('historical_results'),
                   'source': '_profile/bet-sizing.json'}
    opening = None
    if profile_dir and (Path(profile_dir) / 'opening-ranges.json').is_file():
        op = json.loads((Path(profile_dir) / 'opening-ranges.json').read_text())
        opening = {k: op.get(k) for k in ('observed', 'source', 'scope', 'ranges')}
        opening['source_file'] = '_profile/opening-ranges.json'

    if sdir.exists():
        shutil.rmtree(sdir)
    classify = Classifier()
    hand_rows = []
    for h in hands:
        hid = h['id']
        if not SAFE_ID.match(hid):
            raise ExportError(f'unsafe hand id {hid!r}')
        sides = seats(h)
        streets, solved = [], []
        for st in STREETS:
            name = f'{hid}_{st}'
            have = (src / 'inputs' / f'{name}.txt').is_file() and (src / 'outputs' / f'{name}.json').is_file()
            entry = {'street': st, 'solve': name if have else None}
            if have:
                sol = export_solve(src, name, h, sides, classify, stakes, profile)
                dump(sdir / 'solves' / f'{name}.json', sol)
                entry.update(decisions=sol['decisions'], observed_path=sol['observed_path'],
                             residual_pct=sol['convergence']['summary_pct'],
                             status=sol['convergence']['status'], target_pct=sol['convergence']['target_pct'],
                             handoff_supported=sol['handoff']['supported'])
                if not (src / 'outputs' / f'{name}.log').is_file():
                    entry['log_missing'] = True
                solved.append(st)
            else:
                entry['unavailable'] = ('Multiway: outside the heads-up solver.' if h.get('multiway_flop')
                                        else 'No saved solve for this street in the source session.')
            streets.append(entry)
        shot = next((p for p in pngs if STAKE_RE.search(p) and STAKE_RE.search(p).group(3) == hid), None)
        if shot:
            dst = sdir / 'screenshots' / f'{hid}.png'
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(srcmap[shot], dst)
            if sha256(dst) != hashes[shot]:
                raise ExportError(f'screenshot copy verification failed for {hid}')
        section = rep['hands'].get(hid, '')
        leak = mentions(section, tokens)
        if leak:
            raise ExportError(f'hand {hid} narrative names a non-fixture hand ({leak}); refusing to export')
        m = re.search(r'^\*\*(.+?)\*\*', section, re.M)
        flags = sum(1 for s in streets for d in s.get('decisions', []) if d['flag'])
        hand = {
            'id': hid, 'session': sid, **sides, 'board': h['board'], 'stakes': stakes,
            'start': {'pot_cents': h['pot'], 'stack_cents': h['stack']},
            'transcription_note': h.get('note'),
            'headline': m.group(1) if m else None,
            'narrative_html': md.render(section, None) if section else None,
            'narrative_source': f'REPORT.md § Hand-by-hand review › {hid}' if section else None,
            'timeline': timeline(h, sides), 'streets': streets, 'flag_rule': FLAG_RULE,
            'screenshot': ({'url': f'/api/study/sessions/{sid}/screenshots/{hid}', 'original_name': Path(shot).name,
                            'sha256': hashes[shot], 'note': 'Original PNG, byte-identical copy'} if shot else None),
            'source_files': {k: hashes[k] for k in sorted(hashes) if hid in k},
        }
        dump(sdir / 'hands' / f'{hid}.json', hand)
        hand_rows.append({'id': hid, 'hero': h['hero'], 'hero_seat': sides['hero']['seat'], 'hero_side': sides['hero']['side'],
                          'villain_seat': sides['villain']['seat'], 'board': h['board'], 'headline': hand['headline'],
                          'streets_solved': solved, 'flags': flags,
                          'max_residual_pct': max((s['residual_pct'] or 0 for s in streets if s.get('residual_pct') is not None), default=None),
                          'capped': [s['street'] for s in streets if s.get('status') == 'provisional_above_target']})
    notes, dropped = session_notes(rep, tokens)
    session = {
        'id': sid, 'title': meta.get('title') or sid, 'test_fixture': bool(meta.get('test_fixture')),
        'source_session': meta.get('source_session'), 'hands': hand_rows, 'stakes': stakes,
        'scope': (f'Test fixture: {len(hand_rows)} real hands copied from source session {meta.get("source_session")}. '
                  'Not a migration of all sessions.' if meta.get('test_fixture') else None),
        'notes': notes, 'notes_dropped': dropped, 'flag_rule': FLAG_RULE, 'engine': ENGINE,
        'opening_profile': opening, 'sizing_profile': profile,
        'read_only': 'Historical evidence. No edits, re-analysis or TexasSolver runs from GTOpen; new solves are native GTOpen only.',
        'source_manifest_sha256': manifest_sha, 'exporter_version': EXPORTER_VERSION,
    }
    dump(sdir / 'session.json', session)
    dump(marker, stamp)
    write_index(data)
    return {'session': sid, 'skipped': False, 'hands': len(hand_rows)}


def write_index(data):
    snap = Path(data) / 'snapshot'
    rows = []
    for d in sorted(snap.iterdir()) if snap.is_dir() else []:
        f = d / 'session.json'
        if d.is_symlink() or not d.is_dir() or not SAFE_ID.match(d.name) or not f.is_file():
            continue
        s = json.loads(f.read_text())
        rows.append({'id': s['id'], 'title': s['title'], 'test_fixture': s['test_fixture'],
                     'hands': len(s['hands']), 'stakes': s['stakes'], 'source_session': s['source_session'],
                     'street_solves': sum(len(h['streets_solved']) for h in s['hands']),
                     'flags': sum(h['flags'] for h in s['hands'])})
    dump(snap / 'index.json', {'sessions': rows, 'exporter_version': EXPORTER_VERSION})


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('--source', required=True, help='one historical session folder')
    ap.add_argument('--data', required=True, help='Study Lab data folder (sources/ + snapshot/)')
    ap.add_argument('--profile', help='folder with opening-ranges.json / bet-sizing.json')
    ap.add_argument('--force', action='store_true', help='rebuild the snapshot even when unchanged')
    a = ap.parse_args(argv)
    if not equity.AVAILABLE:
        print('treys is not installed; use the work-local venv', file=sys.stderr)
        return 2
    try:
        res = export_session(a.source, a.data, a.force, a.profile)
    except ExportError as e:
        print(f'export refused: {e}', file=sys.stderr)
        return 1
    print(json.dumps(res))
    return 0


if __name__ == '__main__':
    sys.exit(main())
