# Study Lab

The **Study Lab** section reviews saved study sessions inside GTOpen:
session list → hand list → review with the original screenshot, the recorded
action timeline, the review narrative, hero and villain range matrices, the
archived strategy at every saved street/action node, range composition and
equity. It is **read-only**. Historical TexasSolver strategies are shown as
labelled evidence; new solving happens only in native GTOpen.

## Data flow

1. `tools/studylab/export_snapshot.py` reads one historical session folder
   (`session.json` with SHA-256 file list, `hands.json`, `REPORT.md`,
   `hands/*.png`, `inputs/*.txt`, `outputs/*`) and writes:
   - `sources/<id>/` — byte-identical, read-only copies plus `MANIFEST.sha256`
     (declared hashes are verified before and after copying; an existing copy is
     never overwritten);
   - `snapshot/<id>/` — precomputed JSON for every saved node, and the
     screenshots by hand id.
   It never runs TexasSolver and drops the configs' historical `dump_result`
   paths. Output is reproducible (no timestamps) and incremental (unchanged
   sessions are skipped; use `--force` after changing the exporter).
2. The server serves `snapshot/` read-only over GET at `/api/study/…` (see
   `crates/server/src/studylab.rs`). Requests name ids, never paths; symlinks
   and anything outside the snapshot root are refused.

The data folder is `GTOPEN_STUDYLAB_DIR`, default `cache/studylab/`
(gitignored). Hand data is private: do not commit or publish it.

```sh
python3 -m venv <work>/venv && <work>/venv/bin/pip install treys
<work>/venv/bin/python -I tools/studylab/export_snapshot.py \
  --source <session folder> --data <studylab dir> [--profile <profile folder>]
GTOPEN_STUDYLAB_DIR=<studylab dir> ./target/release/gto-server
```

## Conventions

- Seats use GTOpen indexing everywhere (0 = OOP, 1 = IP). TexasSolver's
  0 = IP / 1 = OOP is kept only as `texas_player`.
- Chips stay the source's integer cents; big blinds are derived from the stake
  in the screenshot names (`$0.01_$0.02` → 2c = 1bb).
- Equity labels: river = exact; turn = exact over every river card; flop =
  Monte Carlo with its sample count and standard error. Whole-range equity
  charts are exported for river nodes only; elsewhere they say so.
- Range categories are descriptive card facts (Treys), not solver output.
- Narrative: only the fixture hands' sections of `REPORT.md`; report-level
  notes are copied with their source location unless they name other hands or
  quote whole-session counts (the skipped notes are listed).

## Open in GTOpen

Available at the **root of a saved street** for heads-up spots. It stages, for
review in Setup: the street's exact board, pot and effective stack (in bb), both
saved ranges **verbatim** (per-combo weights such as `1.4e-07` are sent to
`/api/spot` unchanged while the grid is untouched), and the source bet menus in
GTOpen syntax, with a list of engine/model/sizing differences. Nothing changes
until **APPLY TO SETUP**, and nothing is built or solved until you press
**BUILD TREE** and **SOLVE**. Mid-street nodes and multiway hands are disabled
rather than inventing ranges. The user's sizing profile can replace the bet
menus as a clearly labelled future preset; the archived solve is never
relabelled.

The optional **sizing profile** replaces only the bet menus of the solved
streets with the user's profile sizes, and keeps every bet size the hand
actually recorded on those streets (added to the right player's bet or donk
list; all-ins are covered by `a`). Kept sizes and observed raises are listed
for review; raise menus stay the source's. The differences list explains, not
equates, the engines' conventions: all-in threshold rules, the raise cap
(TexasSolver default vs GTOpen `max_raises 10`) and TexasSolver's whole-chip
bet rounding.

In Setup, the last validated range text applied to a player (Study stage,
typed text, load or restore) is sent verbatim; painting, clear or fill on the
grid makes the grid authoritative. Switching player tabs or views never
changes it. Loading another spot (Load, Preflop export, report transfer)
clears the Study stage, and the stage badge reports any later Setup edit.

## Limitations

- Milestone scope: one read-only test fixture of three real hands. No other
  sessions are migrated.
- The exporter supports the **test-fixture schema only** (`session.json` with
  `id`, `hands` as a list of hand ids, `files` as path/sha256 objects).
  Original study sessions use `session_id` and list hands as file/hash objects;
  the exporter refuses them with a clear message. A tested adapter is needed
  before any full migration.
- Opening profiles are shown as reference only; archived solves keep their own
  analyst-selected priors, engine, convergence and sizing labels.
- No TexasSolver runtime, job queue or custom solve builder is exposed.

## Tests

```sh
node tools/test_studylab.mjs                      # + GTOPEN_STUDYLAB_DIR=… for the real snapshot
python -I tools/studylab/test_export.py           # + STUDYLAB_SOURCE=… STUDYLAB_PROFILE=… (needs treys)
cargo test --release -p server studylab
```
