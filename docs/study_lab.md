# Study Lab: the hand tracker

The Study Lab (the STUDY LAB button at the top left) imports GGPoker
hand histories and shows them in three tabs on the side rail:

- **Hands**: every imported hand in a table. Sort by any column, filter
  by date, uploader, position, pot type, tag or file, and tag hands with
  a colour and a note. Click a row to open the hand in a side panel,
  street by street. **Replay hand** steps through it at a table.
  **Study this spot** is not supported yet. It would need a default
  preflop range for every position, and most hands are multiway.
- **Results**: cumulative winnings in big blinds (green) beside the all-in
  EV line (orange), plus a stat strip. The filters apply here too.
- **Uploads**: import files and list the uploaded files ("sessions").

## Supported format

GGPoker **No Limit Hold'em cash games** only, in English `.txt` hand
histories as GG exports them (Rush & Cash included). The app refuses
tournaments, other sites and other games with a plain message.

A hand **run twice or three times** imports whole. Hero's result is the
money collected over every run. The Board column and the streets show the
first run; the side panel and the replayer's showdown show every board and
who took each run. All-in EV does not change with the number of runs (each
run is a fair deal of the same cards), so it is computed as for one run.

A Rush & Cash **Cash Drop** (`Cash Drop to Pot : total $0.2`) is money the
room adds to the pot before the deal. No seat pays it and it is not in
anyone's result, but it is in the pot, the winner takes it, and all-in EV
counts it in the main pot. The side panel lists it at the top of PREFLOP.

The parser is strict on purpose. A hand with a line it does not know, or
whose money does not add up (money put in ≠ total pot, or money collected ≠
pot minus rake and fees), is rejected and listed in the upload report. It
is never imported half-understood.

## Uploaders

GTOpen is often shared by a few people. Every upload names its
**uploader**, picked from a list that anyone can add to (UPLOAD → + ADD). The
upload buttons stay disabled until a name is chosen. The page remembers the
last choice, and the Uploader filter starts on it.

Uploaders are **labels, not logins**. Anyone using the app can pick any name
and can see or delete anyone's hands. Hands are kept per uploader, so two
people who sat at the same table keep separate copies of the same GG hand,
each seen from their own Hero. A name can be removed only while no file
uses it, which is there to fix a typo.

## Where the data lives

`saves/hands/hands.json`, next to the solver saves, written atomically
after each change. `/saves` is gitignored.

Hand histories are private. Never commit them, and that includes test
fixtures copied from real files. If the file cannot be read, it is moved
aside as `hands.json.corrupt-<time>` and the Lab starts empty, so nothing
is overwritten.

Each stored hand keeps its original text. When the parser changes
(`PARSER_VERSION` in `crates/server/src/hands/gg.rs`), the server parses
the stored hands again at start, and keeps their tags, notes and files.

## Columns

| Column | Meaning |
|---|---|
| Tag | Colour tag (red, orange, yellow, green, blue, purple) and a dot when the hand has a note. Click to edit. |
| Date | As written in the file, with no time zone change. |
| Position | Hero's seat: UTG HJ CO BTN SB BB at 6-max (the same names as the Preflop Lab). |
| Hand | Hero's cards. Sorted by pairs, then high card, low card, suited first. |
| Board | The cards dealt before Hero's last action. When Hero folds, it stops at the fold. Otherwise it is the full board, all-in run-outs included. |
| Pot type | `Preflop` if the hand never saw a flop, otherwise the number of preflop raises: `Limped`, `SRP`, `3-bet`, `4-bet`, `5-bet+`. |
| Preflop … River | One letter per action, every player, blinds left out: F fold, X check, C call, B bet, R raise. `—` is an all-in run-out. Streets after Hero folded are still shown. |
| Pot (bb) | The total pot, rake included. |
| Win/Loss (bb) | Hero's money back minus money put in. A dot marks an all-in hand; its tip shows the all-in EV. |
| Rake (bb) | The pot's rake. The tip shows the jackpot and other fees too. |
| Eff. stack (bb) | The smaller of Hero's stack and the largest other stack dealt in. |
| Filename, Source, Uploader | The file and upload that first imported the hand. |

## All-in EV

All-in EV applies when betting ended before the river with Hero still in
and every other player still in showing cards. The pots, side pots included,
are rebuilt from what each player put in. Hero's share of each pot is
**exact**: every run-out of the missing board cards is enumerated, with no
sampling. The rake and fees are taken out of every pot in proportion. In
any other hand, the all-in EV equals the result.

Limits:

- It uses shown cards only. A player who mucked leaves the hand out.
- **EV Cashout** (GGPoker). When Hero takes it, the money is counted in the
  result: `Pays Cashout Risk ($X)` is subtracted. The line for the losing
  side, `Receives Cashout ($X)`, is an assumed format that no real file has
  shown yet. A hand with a different line is rejected as unrecognised,
  which is the cue to fix the parser. Another player's cashout does not
  change Hero's money.

## API (`/api/hands/…`)

Request bodies reject unknown keys with a 422. All money is in cents.

| Method & path | Body | Reply |
|---|---|---|
| `GET /api/hands` | | `{parser_version, hands:[row…]}` (every column, without the raw text) |
| `GET /api/hands/{id}` | | The hand detail the side panel and replayer read: players, posts, streets and actions, showdown, cashout, fees, Hero's result |
| `GET /api/hands/{id}/raw` | | The original hand text (`text/plain`) |
| `GET /api/hands/sessions` | | `{sessions:[{key, filename, uploader, day_first, day_last, tracked, uploaded_at, source, rejected}]}` (`uploaded_at` in unix seconds) |
| `GET /api/hands/uploaders` | | `{uploaders:[{id, name, sessions}]}` |
| `POST /api/hands/uploaders` | `{name}` | `{id, name}`. A 422 for an empty, too long (over 40 characters) or duplicate name (case ignored) |
| `POST /api/hands/uploaders/delete` | `{id}` | `{deleted:true}`. A 409 while files use it |
| `POST /api/hands/upload` | `{uploader, source:"file"\|"folder", files:[{filename, text}]}` | `{files:[{filename, imported, duplicates, rejected:[{hand_id, reason}], error}]}`. An unknown uploader gets a 400 |
| `POST /api/hands/delete` | `{ids}` | `{deleted}` |
| `POST /api/hands/note` | `{ids, tag?, note?}` | `{updated}`. A key that is left out is unchanged, and `tag: null` clears the tag |
| `POST /api/hands/sessions/delete` | `{keys}` | `{deleted_sessions, deleted_hands}`. A hand also in another file stays |

Ids carry the uploader: a hand is `u1:GG:RC9000000001` and a file
(session) is `u1/<filename>`. The same file uploaded again by the same
uploader updates its session, and the hands already stored count as
duplicates.

## Code and tests

- Server: `crates/server/src/hands/`. `gg.rs` is the parser, `allin.rs` the
  equity, `mod.rs` the store and the API.
  Run `cargo test --release -p server hands`.
- Page: `web/js/hand_lab.js` (tabs, table, uploads, results),
  `web/js/hand_panel.js` (side panel, replayer) and `web/js/hand_lab_data.js`
  (the pure logic). Run `node tools/test_hand_lab.mjs`.
- To check a real file locally without committing it, run:
  `GTOPEN_HANDS_SAMPLE=<path> cargo test --release -p server reference_file -- --ignored --nocapture`.
