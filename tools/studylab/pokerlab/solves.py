"""Read upstream TexasSolver CLI configs, logs and dumped strategy trees.

Facts verified against the pinned upstream source
(TexasSolver commit 6dfb65b):
- GameTree.cpp: player 0 is IP, player 1 is OOP.
- CommandLineTool.cpp: `set_pot P` puts P/2 in each player's commit;
  `set_effective_stack S` is the remaining stack behind.
- GameTree.cpp: `BET x` and `RAISE x` both *add* x chips to the actor's
  commit on this street (RAISE x is not "raise to x"); CALL matches.
- PrivateRangeConverter.cpp: combo weights <= 0.005 are dropped.
- With `set_dump_rounds 1` only the current street is exported; chance nodes
  carry only `deal_number`; fold/showdown terminals are not exported.
"""
import json
import re
from collections import OrderedDict
from pathlib import Path

from .cards import parse_range, canon, combo_class, ALL_CLASSES, class_combos

STREETS = ['flop', 'turn', 'river']
PLAYER_SIDE = {0: 'IP', 1: 'OOP'}


def parse_config(text):
    cfg = {'bet_sizes': [], 'commands': []}
    for line in text.splitlines():
        line = line.strip()
        if not line:
            continue
        cmd, _, arg = line.partition(' ')
        cfg['commands'].append(cmd)
        if cmd == 'set_pot':
            cfg['pot'] = float(arg)
        elif cmd == 'set_effective_stack':
            cfg['stack'] = float(arg)
        elif cmd == 'set_board':
            cfg['board'] = arg.split(',')
        elif cmd == 'set_range_ip':
            cfg['range_ip'] = arg
        elif cmd == 'set_range_oop':
            cfg['range_oop'] = arg
        elif cmd == 'set_bet_sizes':
            parts = arg.split(',')
            cfg['bet_sizes'].append({'player': parts[0], 'street': parts[1], 'type': parts[2],
                                     'sizes': [float(x) for x in parts[3:]]})
        elif cmd == 'set_accuracy':
            cfg['accuracy'] = float(arg)
        elif cmd == 'set_max_iteration':
            cfg['max_iteration'] = int(arg)
        elif cmd == 'set_thread_num':
            cfg['threads'] = int(arg)
        elif cmd == 'set_use_isomorphism':
            cfg['isomorphism'] = int(arg)
        elif cmd == 'set_allin_threshold':
            cfg['allin_threshold'] = float(arg)
        elif cmd == 'set_print_interval':
            cfg['print_interval'] = int(arg)
        elif cmd == 'set_dump_rounds':
            cfg['dump_rounds'] = int(arg)
    board = cfg.get('board') or []
    cfg['street'] = {3: 'flop', 4: 'turn', 5: 'river'}.get(len(board))
    return cfg


LOG_ITER = re.compile(r'^Iter: (\d+)\s*$')
LOG_TOTAL = re.compile(r'^Total exploitability ([-\d.eE+]+) precent')


def parse_log(text):
    """Convergence series from the solver's own stdout (`Total exploitability
    X precent` is percent of the starting pot, per upstream)."""
    series = []
    it = None
    for line in text.splitlines():
        line = line.strip().split('\r')[-1]
        m = LOG_ITER.match(line)
        if m:
            it = int(m.group(1))
            continue
        m = LOG_TOTAL.match(line)
        if m and it is not None:
            try:
                series.append({'iteration': it, 'exploitability_pct': float(m.group(1))})
            except ValueError:
                pass
    return series


def convergence_summary(series, cfg):
    target = cfg.get('accuracy')
    last = series[-1] if series else None
    out = {'series': series, 'target_pct': target, 'max_iteration': cfg.get('max_iteration'),
           'last': last}
    if last is None:
        out['status'] = 'unknown'
    elif target is not None and last['exploitability_pct'] <= target:
        out['status'] = 'target_reached'
    else:
        out['status'] = 'provisional_above_target'
    return out


class Tree:
    """A loaded solve: config + dumped tree + derived root ranges."""

    def __init__(self, cfg, tree, convergence, meta):
        self.cfg = cfg
        self.tree = tree
        self.convergence = convergence
        self.meta = meta
        self.board = cfg['board']
        self.street = cfg['street']
        # Root reach: the exact config input range, upstream-pruned, board-filtered.
        self.root = {0: parse_range(cfg['range_ip'], self.board),
                     1: parse_range(cfg['range_oop'], self.board)}

    # ---- traversal -------------------------------------------------------
    def walk(self, path):
        """Follow action names from the root. Returns a dict describing where
        the path ends and the reach-weighted ranges there."""
        if len(path) > 40:
            raise ValueError('path too deep')
        node = self.tree
        weights = {0: dict(self.root[0]), 1: dict(self.root[1])}
        commits = {0: 0.0, 1: 0.0}
        history = []
        missing = {0: 0, 1: 0}
        end = None
        for i, action in enumerate(path):
            if node is None or node.get('node_type') != 'action_node':
                raise ValueError('path continues past a non-action node')
            if action not in node['actions']:
                raise ValueError(f'unknown action at depth {i}: {action!r}')
            p = node['player']
            ai = node['actions'].index(action)
            table = {canon(k): v for k, v in node['strategy']['strategy'].items()}
            new = {}
            for c, w in weights[p].items():
                probs = table.get(c)
                if probs is None:
                    missing[p] += 1
                    continue
                new[c] = w * probs[ai]
            weights[p] = new
            kind, amount = split_action(action)
            if kind in ('BET', 'RAISE'):
                commits[p] += amount
            elif kind == 'CALL':
                commits[p] = commits[1 - p]
            history.append({'player': p, 'action': action})
            child = node.get('childrens', {}).get(action)
            if child is None:
                end = terminal_kind(kind, history, self.street, commits)
                node = None
                if i != len(path) - 1:
                    raise ValueError('path continues past a terminal node')
            else:
                node = child
        return {'node': node, 'weights': weights, 'commits': commits,
                'history': history, 'terminal': end, 'missing_strategy': missing}

    def node_view(self, path, labels, hero=None):
        w = self.walk(path)
        node = w['node']
        pot0 = self.cfg['pot']
        commits = w['commits']
        out = {
            'path': path, 'street': self.street, 'board': self.board,
            'pot_start': pot0, 'commits': {'0': commits[0], '1': commits[1]},
            'pot_now': pot0 + commits[0] + commits[1],
            'stack_start': self.cfg['stack'],
            'history': w['history'], 'missing_strategy': w['missing_strategy'],
            'labels': labels,
        }
        if node is None:
            out['node_type'] = w['terminal']
        elif node.get('node_type') == 'chance_node':
            out['node_type'] = 'chance'
            out['deal_number'] = node.get('deal_number')
        else:
            out['node_type'] = 'action'
            p = node['player']
            out['actor'] = p
            out['actions'] = [describe_action(a, commits, p, pot0) for a in node['actions']]
            to_call = commits[1 - p] - commits[p]
            if to_call > 0:
                final = pot0 + 2 * commits[1 - p]
                out['facing'] = {'to_call': to_call, 'final_pot_if_call': final,
                                 'required_equity': to_call / final}
            out['children'] = list(node.get('childrens', {}).keys())
        table = None
        if out['node_type'] == 'action':
            table = {canon(k): v for k, v in node['strategy']['strategy'].items()}
        out['ranges'] = {}
        for p in (0, 1):
            acting = out.get('actor') == p
            out['ranges'][str(p)] = range_view(w['weights'][p], self.root[p], self.board,
                                               table if acting else None,
                                               len(node['actions']) if acting else 0)
        return out, w, table


def split_action(a):
    parts = a.split()
    if len(parts) == 2:
        return parts[0], float(parts[1])
    return parts[0], 0.0


def terminal_kind(kind, history, street, commits):
    if kind == 'FOLD':
        return 'fold'
    if street == 'river':
        return 'showdown'
    return 'next_street_not_exported'


def describe_action(a, commits, p, pot0):
    kind, amount = split_action(a)
    d = {'name': a, 'kind': kind, 'amount': amount}
    pot_before = pot0 + commits[0] + commits[1]
    if kind == 'BET':
        d['label'] = f'Bet {fmt_c(amount)}'
        d['pct_pot'] = 100 * amount / pot_before if pot_before else None
        d['total'] = commits[p] + amount
    elif kind == 'RAISE':
        total = commits[p] + amount
        d['label'] = f'Raise to {fmt_c(total)}'
        d['total'] = total
    else:
        d['label'] = kind.capitalize()
    return d


def fmt_c(x):
    return f'{x:g}c'


def range_view(weights, root, board, table, n_actions):
    """Aggregate per 13x13 class. `weights` are reach weights at this node
    (root input weight x product of this player's own action probabilities);
    `legal` counts board-compatible combos. Action mixes are reach-weighted."""
    cells = {}
    total = 0.0
    action_tot = [0.0] * n_actions
    for label in ALL_CLASSES:
        cells[label] = {'legal': 0, 'weight': 0.0, 'root_weight': 0.0,
                        'mix': [0.0] * n_actions}
    for c in class_iter(board):
        cells[combo_class(c)]['legal'] += 1
    for c, w in root.items():
        cells[combo_class(c)]['root_weight'] += w
    for c, w in weights.items():
        if w <= 0:
            continue
        cell = cells[combo_class(c)]
        cell['weight'] += w
        total += w
        if table is not None and c in table:
            for i, pr in enumerate(table[c]):
                cell['mix'][i] += w * pr
                action_tot[i] += w * pr
    for cell in cells.values():
        if cell['weight'] > 0 and n_actions:
            cell['mix'] = [x / cell['weight'] for x in cell['mix']]
        cell['weight'] = round(cell['weight'], 6)
        cell['root_weight'] = round(cell['root_weight'], 6)
    return {'total_weight': total,
            'combos_positive': sum(1 for w in weights.values() if w > 1e-9),
            'action_freq': [x / total for x in action_tot] if total and n_actions else [],
            'cells': cells}


_legal_cache = {}


def class_iter(board):
    key = tuple(sorted(board))
    if key not in _legal_cache:
        b = set(board)
        out = []
        for label in ALL_CLASSES:
            for c in class_combos(label):
                if c[:2] not in b and c[2:] not in b:
                    out.append(c)
        _legal_cache[key] = out
    return _legal_cache[key]


def combos_view(w, table, label, board, actor):
    """Per-combo detail for one class at a node."""
    b = set(board)
    rows = []
    for c in class_combos(label):
        if c[:2] in b or c[2:] in b:
            rows.append({'combo': c, 'blocked_by_board': True})
            continue
        row = {'combo': c, 'blocked_by_board': False, 'weights': {}}
        for p in (0, 1):
            row['weights'][str(p)] = w['weights'][p].get(c, 0.0)
        if table is not None and c in table:
            row['strategy'] = table[c]
        rows.append(row)
    return rows


class TreeCache:
    def __init__(self, size=12):
        self.size = size
        self.items = OrderedDict()

    def get(self, key, loader):
        if key in self.items:
            self.items.move_to_end(key)
            return self.items[key]
        value = loader()
        self.items[key] = value
        while len(self.items) > self.size:
            self.items.popitem(last=False)
        return value


def load_tree(config_path: Path, tree_path: Path, log_path: Path, meta):
    cfg = parse_config(config_path.read_text())
    tree = json.loads(tree_path.read_text())
    series = parse_log(log_path.read_text(errors='replace')) if log_path.exists() else []
    return Tree(cfg, tree, convergence_summary(series, cfg), meta)
