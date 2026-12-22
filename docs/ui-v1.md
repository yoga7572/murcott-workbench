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
- Queue item `kind`: `candidate`, `question`, `delivery`, `denied`, `flag`.
  `text` is quoted user text or `null`.
- Search `source`: `message`, `code`, `terminal`, `doc`, `wiki`.
- `code` in an error is stable and translated. `error` is English, for logs.

## Reads

| Route | Returns |
| --- | --- |
| `GET /ui/state` | `state.json`: project, seats, tasks, the three queues, terminal backend |
| `GET /ui/tasks/T` | `task.json`: the task's cards in order, and `composer` |
| `GET /ui/tasks/T/diff?cand=SHA` | `diff.json`: files, hunks, numbered lines |
| `GET /ui/tasks/T/terminal?dispatch=ID` | `terminal.json`: recent output, read-only |
| `GET /ui/search?q=TEXT&scope=project` | `search.json`: hits, `total`, `shown`, `truncated` |
| `GET /ui/docs` and `GET /ui/docs?path=P` | `docs.json`: the project's meta files, read-only |
| `GET /ui/events` | SSE. Each message is `{"rev":N}`. Refetch what is on screen |

## Cards

Every card has `id`, `type`, `at` and `by`. Unknown types render as plain text
from `text`. A fact the host cannot establish is `null`. The client shows its own word for unknown.

- `message`: `text`, `to`, `mode` (`main` or `aside`), `delivery`
  (`none`, `sent`, `failed`). A bubble. Only people and seats produce it.
- `rule`: `rev`, `text`.
- `dispatch`: `seat`, `role`, `gen`, `stage`, `fault`, `actions`. `stage` is one
  of `pending`, `opened`, `sent`, `ended`, `received`, `fault`, `replaced`,
  `unknown`. `ended` means the turn is over without a receipt. After a restart
  terminal facts are `unknown`; ledger facts stay.
- `candidate`: `cand`, `base`, `seat`, `files`, `adds`, `dels`, `dirty`, `note`,
  `receipt` (`{work, text}` or null), `counters`, `verdict`, `actions`.
- `counter`: `cand`, `text`, `path`, `line`, `open`.
- `question`: `text`, `open`, `actions`.

`actions` lists only what the owner can do now. Clients never guess.

## Writes

Every write carries `id`, a client-made unique ID. Repeating an ID returns the
first result. Errors are `{error, code}` with a non-2xx status.

| Route | Body |
| --- | --- |
| `POST /ui/settings` | `{id, locale}` |
| `POST /ui/tasks` | `{id, title, text, acceptance}` |
| `POST /ui/tasks/T/say` | `{id, text, to, mode}` |
| `POST /ui/tasks/T/dispatch` | `{id, seat, role, target?}` |
| `POST /ui/dispatch/ID/open` | `{id}`: prepare the checkout and start the native CLI |
| `POST /ui/dispatch/ID/send` | `{id}`: hand over the packet. Allowed only when idle |
| `POST /ui/tasks/T/counter` | `{id, cand, text, path?, line?}` |
| `POST /ui/tasks/T/judge` | `{id, cand, verdict, text, seen}` |

`open` and `send` are separate because a new checkout can make the CLI ask
whether to trust the folder. The owner answers that in the real terminal.
`judge` takes `verdict` `PASS` or `FAIL`. `seen` lists the open counter IDs that
were on screen. The host refuses the call if another one arrived meanwhile.
Without an enrolled device a judgment is stored with `unsigned: true`.
`dispatch` refuses the candidate's own seat, or its vendor, as reviewer.

## Terminal backends

`core/terminal/<name>.mjs` implements `create`, `inspect`, `send`, `read`,
`close` and `list`. `inspect` returns `alive`, `exit`, `foreground`, `idle` and
`turn`, with `null` for anything the backend cannot know. Completion comes only
from the ledger receipt. Herdr is the first backend. Nothing outside
`core/terminal/` names it.
