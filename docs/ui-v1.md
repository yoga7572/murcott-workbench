# UI contract v1

One host process serves both the browser page (`web/`) and the Herdr mod
(`mods/workbench/`). Both render the same JSON. Neither computes ledger state.
Samples are in `tests/ui-v1/*.json`. Synthetic data, safe to publish.

## Starting and signing in

`node core/app.mjs ROOT [PORT]` starts the host on the private Unix socket and
on 127.0.0.1. It prints one line of JSON: `{socket, url}`. `url` ends in
`/#code=ONE_TIME_CODE`. The page posts the code to `POST /ui/login {code}` and
gets an `HttpOnly; SameSite=Strict` session cookie. A code works once.
A signed-in client gets a code for another device with `POST /ui/pair {}`, which
returns `{url, expires}`. That code lasts five minutes and is never stored. A
seat has no session, so it cannot make one.
Every `/ui/` route needs that session. Every POST also needs an `Origin` equal
to the page's own origin, and `Content-Type: application/json`.
The owner credential never goes into a file or into a seat's environment.
The mod uses the Unix socket through a small Node bridge.

## Language

The host sends codes, never interface text. Clients translate them. Text typed
by a person or a seat is sent as written and never translated. Interface files:
`en`, `zh-Hans`, `zh-Hant`, with the same keys. Dates and numbers use the
chosen language.

The language is one setting for the whole product, stored by the host. It is
`en` until the owner picks `en`, `zh-Hans`, `zh-Hant` or `system`. `/ui/state`
returns it as `locale`, and `POST /ui/settings {id, locale}` changes it. The
host then sends an SSE update, so the desktop and the phone switch together.
Each client keeps the last value for screens shown before sign-in.

Agents never see this setting. It is not in the ledger, a packet, a seat's
environment or a native CLI's configuration. Text that Murcott writes to a seat
is fixed English. The owner's words are sent as written, and a seat answers in
the language of those words.

- Seat `state`: `idle`, `working`, `received`, `fault`, `unknown`.
- Task `stage`: `todo`, `working`, `deciding`, `returned`, `accepted`.
- Queue item `kind`: `candidate`, `question`, `answer`, `stopped`, `delivery`,
  `denied`, `flag`. `answer`: the program of a dispatch shows a question in its terminal.
  `stopped`: its turn ended without a receipt. Every seat that waits has an item of its
  own in `decide`, whatever else its task waits for; `ref` is the dispatch.
  `text` is quoted user text or `null`.
- Search `source`: `message`, `code`, `terminal`, `doc`, `wiki`.
- `code` in an error is stable and translated; `core/refusals.mjs` lists them all.
  `detail` fills the gaps in the translation: `path`, `fix` (a shell command that repairs
  it), `to`, `seat`, `used`, `max`, `why`, `n` (a number of files), `file`. `error` is English, for logs, and shown only for a
  code the client does not know.
- `state.setup` lists what keeps work from starting, all at once: `{code, …detail}` with
  the same codes. `seat_env_unknown` and `recycle_elsewhere` are there too and block nothing.
- `state.worktrees` is `{used, max, held}`. `held` names the task, dispatch and seat of
  each working copy, and whether it can be released now.
- `state.recycle` is `{days, items}`: what was released or tidied up and is not deleted yet,
  newest first. An item has `id`, its source `task`, `ref`, `seat`, `role` and `gen`, `at`,
  `until` (deleted after this), `bytes` on the disk (`null` until measured), `from` (where it
  was) and `path` (where it is now).
- `state.project.checks` is `{commands, auto}`: what the host will run after a report.

## Reads

| Route | Returns |
| --- | --- |
| `GET /ui/state` | `state.json`: project, seats, tasks, the three queues, terminal backend |
| `GET /ui/tasks/T` | `task.json`: the task (`devices`: how many enrolled devices can sign), its cards in order, and `composer` |
| `GET /ui/tasks/T/diff?cand=SHA` | `diff.json`: files, hunks, numbered lines |
| `GET /ui/tasks/T/terminal?dispatch=ID` | `terminal.json`: recent output, read-only |
| `GET /ui/tasks/T/activity?dispatch=ID&after=CURSOR` | `activity.json`: what the agent said and did |
| `GET /ui/search?q=TEXT&scope=project` | `search.json`: hits, `total`, `shown`, `truncated` |
| `GET /ui/docs` and `GET /ui/docs?path=P` | `docs.json`: the project's meta files, read-only |
| `GET /ui/events` | SSE. Each message is `{"rev":N}`. Refetch what is on screen |

## Cards

Every card has `id`, `type`, `at` and `by`. Unknown types render as plain text
from `text`. `at` has milliseconds, so that a card and a reply of the same second keep
their order. A fact the host cannot establish is `null`. The client shows its own word for unknown.

- `message`: `text`, `to`, `mode` (`main` or `aside`), `delivery`
  (`none`, `queued`, `sent`, `unknown`). A bubble. Only people and seats produce it.
  `dispatch` is the dispatch these words started, or null; `delivery` is then that of its packet.
- `rule`: `rev`, `text`, `unsigned`, `device` (the enrolled device that signed, or null).
- `judge`: `cand`, `verdict`, `text`, `unsigned`, `device`.
- `dispatch`: `seat`, `role`, `gen`, `target` (the reviewed commit, or null), `earlier` (a newer round of the same line exists, so
  its terminal is marked *Earlier round*), `stage`, `fault`, `actions`, `waiting` (`answer`,
  `stopped` or null) and `checks` (the commands the host runs after its report, empty for
  a review). `stage` is one
  of `pending`, `opened`, `sent`, `ended`, `received`, `fault`, `replaced`,
  `unknown`. `ended` means the turn is over without a receipt. After a restart the
  host finds running programs again by looking only; it is `unknown` until then.
- `candidate`: `cand`, `base`, `seat`, `gen`, `dispatch`, `files`, `adds`, `dels`, `dirty`, `note`,
  `receipt` (`{work, text}` or null: what the seat says), `checks` (below: what the
  host found), `counters`, `verdict`, `judged` (the ID of the
  latest judgment, or null), `actions`.
- `check`: the host's own run of the dispatched commands on one commit. `by` is
  `host`. `cand`, `seat`, `state` (`passed`, `failed`, `skipped`), `reason` (only when
  skipped: `dirty`, `not_head`, `unreadable`, `commit_missing`, `host_error`), `start` (`auto` or
  `owner`), `results`, `stale` (`replaced`: a newer dispatch took over, so this is
  about an earlier commit; `rerun`: the same commit was checked again; or null).
  `results` lists `command`, `exit`, `signal`, `timeout`, `ms`, `bytes`, `sha256` and
  `tail` as in [ledger-v5](ledger-v5.md). `tail` is plain text, never markup.
- `counter`: `cand`, `text`, `path`, `line`, `open`.
- `question`: `text`, `open`, `actions`.

A candidate's `checks` is `{state, done, ref, commands}`. `commands` are those of the
dispatch, `done` counts the finished ones and `ref` is the last `check` card or null.
`state` is `undeclared` (the dispatch names no commands), `none` (not run), `queued`,
`running`, `passed`, `failed` or `skipped`. Only `passed` may be shown as passed, and
a seat's report never changes it. Clients show both, each under its own name.

`actions` lists only what the owner can do now. Clients never guess.

## Naming a seat

`composer.at` has one entry per seat: what naming it in this task does now.
`{seat, does, gen, target, by, why}`. `does` is

- `dev`: a new development round, number `gen`. No round is at work or undecided.
- `review`: an independent review of `target`, the candidate of round `gen` that waits.
- `say`: the seat's terminal for this task runs. The words go there and no round starts.
- `null`: it cannot be chosen. `why` is `in_progress` (`by` works on round `gen`), `starting`
  (its terminal is not ready), `gone` (it made round `gen` and its terminal is closed) or
  `same_vendor` (as `by`, so its review is not independent).

`dev` and `review` are sent as `dispatch` with `text`, `say` as `say`. Words with no
seat chosen in the menu are sent as `say` with `to: null`, or as `POST /ui/tasks`. A client
never reads a name out of the text.

## Activity

The conversation of one dispatch, read from the session file that the native CLI
writes on this machine. Murcott adds no protocol between the owner and the CLI,
and the file is never changed. Only a session whose working directory is this
dispatch's own checkout is read.

`{dispatch, seat, source, state, cursor, more, items}`. `source` is `session`, or
`none` when no session file was found; the client then offers the terminal.
`state` is `working`, `idle`, `waiting` (the CLI shows a question), `finished` or
`unknown`. `after` returns only what came later. Each item has `id`, `at` and `kind`:

- `text`: `by` (`owner` or `seat`), `text` in Markdown.
- `tool`: `name`, `title` (one line: the command, or the file), `status`
  (`running`, `ok`, `error`), `detail` (short output or `null`).

Known secrets are masked and long output is cut. An item sent again with the same
`id` replaces the earlier one. Private reasoning is not shown.

## Writes

Every write carries `id`, a client-made unique ID. Repeating an ID returns the
first result. Errors are `{error, code, detail?}` with a non-2xx status.

| Route | Body |
| --- | --- |
| `POST /ui/settings` | `{id, locale}` |
| `POST /ui/start` | `{id, text, seat, title?, acceptance?}`: create the task, dispatch it and start the CLI in one step |
| `POST /ui/tasks` | `{id, text, title?, acceptance?}` |
| `POST /ui/tasks/T/say` | `{id, text, to, mode}` |
| `POST /ui/pair` | `{}`: a sign-in link for another device |
| `POST /ui/tasks/T/dispatch` | `{id, seat, role, target?, start?, text?}` |
| `POST /ui/dispatch/ID/open` | `{id}`: prepare the checkout and start the native CLI |
| `POST /ui/dispatch/ID/send` | `{id}`: hand over the packet. Allowed only when idle |
| `POST /ui/dispatch/ID/release` | `{id, ignored?}`: move the working copy to the recycle area, keep the branch. Only clean, with nothing left to decide, and nobody working in it. See below |
| `POST /ui/recycle/empty` | `{id, items}`: delete these items of `state.recycle` for good. `items` lists the IDs that were on screen. Ask first |
| `POST /ui/tasks/T/counter` | `{id, cand, text, path?, line?}` |
| `POST /ui/tasks/T/judge` | `{id, cand, verdict, text, seen, judged}` |
| `POST /ui/tasks/T/check` | `{id, cand}`: run the dispatched commands now. Answers at once; the result is a card |

`start` (always on for `/ui/start`) opens the terminal and hands over the packet by
itself, once, when the CLI is first idle. If the CLI asks something first, the
dispatch waits with `fault: awaiting_answer` and continues after the answer.
`dispatch` with `text` records the owner's words and the dispatch in one step; the message has
the ID `<id>.say`, and the packet carries those words. Without `text` it carries the words the task
was created with. A `dev` dispatch is refused with 409 `in_progress` while another round
is at work, and 409 `undecided` while a candidate waits for a verdict. `detail` has `seat` and `n`,
the round.
A missing `title` is the first line of `text`; missing `acceptance` is `text`.

`say` with `mode` `aside` is a side question. It is stored in the ledger, shown and
searchable, and never queued or typed, whoever `to` names: `delivery` stays `none`.
It does not answer a seat's open question. No seat answers it by itself yet.

`say` with `mode` `main` and `to` types exactly the owner's words into that seat's
running terminal for this task. While the seat works, the message is `queued` and is typed when it
is idle, in order. It is never typed twice: an uncertain attempt is `unknown`.
With no running terminal the message is only recorded (`none`). The same holds for
words still queued when the terminal ends or the dispatch is replaced.

`release` answers 409 `ignored_files` with `detail.n` when files that Git ignores would go
with the folder. Nothing was moved then. Ask the owner, and send a new `id` with `ignored` set to
that number. More files than that are refused again. `tree_dirty` and `tree_marked` cannot
be agreed to. `recycle_elsewhere` means the folder cannot be renamed into the recycle area;
it is never deleted instead ([app-v1](app-v1.md)). `recycle/empty` answers `recycle_failed`
with `detail.n` when some items could not be deleted; they are still listed.

`open` and `send` are separate because a new checkout can make the CLI ask
whether to trust the folder. The owner answers that in the real terminal.
`judge` takes `verdict` `PASS` or `FAIL`. `seen` lists the open counter IDs that
were on screen. `judged` is required: the candidate card's `judged` as it was on
screen. The host answers 409 `stale` if another counter or judgment arrived meanwhile.
Without an enrolled device a judgment is stored with `unsigned: true`.
`dispatch` refuses the candidate's own seat, or its vendor, as reviewer.

## Terminal backends

`core/terminal/<name>.mjs` implements `create`, `inspect`, `send`, `read`,
`close` and `list`. `inspect` returns `alive`, `exit`, `foreground`, `idle` and
`turn`, with `null` for anything the backend cannot know. Completion comes only
from the ledger receipt. Herdr is the first backend. Nothing outside
`core/terminal/` names it.
