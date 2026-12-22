# Running the app v1

`node core/app.mjs ROOT [PORT]` serves [ui-v1](ui-v1.md). Node 24, no install.
The first start, step by step, is in [quickstart](quickstart.md). ROOT is a private directory (0700). It holds `app.json`, the ledger and the
dispatch journal. Start the app before or after the terminal backend; `state`
reports `terminal.reachable`.

## app.json

Copy [app.example.json](app.example.json) to `ROOT/app.json`. All paths are
absolute. The file never holds a credential: a seat uses the login its native
CLI already has.

- `project`: `id`, `name`, `repo` (the main checkout), `base` (branch or commit
  new work starts from, default `HEAD`), `meta` (project notes, linked as
  `.meta` in each checkout and shown by `/ui/docs`), `checks` (commands every
  packet asks for and the host runs itself, 1 to 64), `owner` (ledger name, default `owner`).
- `worktrees`: `parent` (private, default `ROOT/worktrees`) and `max` (default
  5). Every directory in `parent` counts. When it is full, dispatch answers
  `worktree_limit`. The app never removes a checkout.
- `terminal`: `backend` names a file in `core/terminal/`; `socket` is its endpoint.
- `seats`: `id`, `name`, `vendor`, `command` (argv, absolute executable) and an
  optional `path`. The default PATH is the one the app was started with.
- `checks` (optional): `auto` (default true) and `seconds` per command (default 600).

## The host's checks

When a seat reports done, the host runs the commands of that dispatch itself and
records a `check` ([ledger-v5](ledger-v5.md)). The commands are copied from
`project.checks` into the dispatch when you hand the work over, so editing `app.json`
changes later dispatches only. Nothing a seat sends becomes a command.

- **Where.** A fresh copy of the commit, made with `git archive` in the temporary
  directory of the app and removed afterwards. It has no `.git` and no ignored files,
  so a check that needs dependencies installs them first, as an earlier command. The
  commands share the copy and run in order; one that fails does not stop the next.
- **With what.** `/bin/sh`, no input, and four variables: `PATH` of the app, an empty
  `HOME`, `TMPDIR` and `LANG`. No seat credential and no variable of the app. Tools
  that need files from your home, such as rustup, do not find them.
- **Limits.** Each command has `checks.seconds`. Then it is killed with everything it
  started. One candidate is checked at a time.
- **Not run.** A candidate with uncommitted content, by the seat's own word or by
  what the host sees in the checkout, is recorded as `skipped` with the reason.
- **Restart.** A run that a stopped host cut short is not recorded and starts over. A
  host that was killed can leave a `murcott-check-` directory, and a command still
  running in it.

**Why it starts by itself.** Handing work over is your explicit action, and the commands
are part of what you hand over: running them carries that dispatch out. It decides
nothing, accepts nothing and reaches nobody. A mandate is for steps no dispatch asked
for. With `"checks": {"auto": false}` nothing runs until you press *Run checks*.

**What it is not.** This is no sandbox. The commands execute the candidate's code under
your account, without the permission prompts of the seat's CLI, and that code can read
your files by their full path. The candidate can also change its own tests: a pass
says these commands ended with 0 on this commit, so look at the changes too.

## A Herdr Core for the seats

The seat's program inherits the environment the Core was started with, so start
it from a normal login shell, not from inside an agent session:

```sh
M="$HOME/Library/Application Support/Murcott"; HC=/absolute/path/to/herdr-core
mkdir -p -m 700 "$M" "$M/core"
export HC_SESSION=murcott HC_SOCKET="$M/core.sock" XDG_STATE_HOME="$M/core"
"$HC" serve                       # returns at once; the Core stays
node core/app.mjs "$M" 4327       # terminal.socket in app.json is "$M/core.sock"
"$HC" ls                          # another shell, same three variables
"$HC" attach t1                   # answer the trust question; ctrl+\ detaches
"$HC" server stop                 # ends the Core and its programs
```

## What survives

A restart signs every browser out and prints a new code. Cards come back from
the ledger. The host looks up each program it started and shows its state again;
it starts nothing and types nothing twice. A packet or a message that was still
waiting goes out when the program is idle. One that was being typed when the host
stopped is `unknown`. A seat's own credential keeps working.

## The conversation

`/ui/tasks/T/activity` reads what the CLIs write for themselves: Claude Code
(vendor `anthropic`) under `$CLAUDE_CONFIG_DIR/projects`, default `~/.claude`, and
Codex (vendor `openai`) under `$CODEX_HOME/sessions`, default `~/.codex`. The
variables are those of the app, so start the Core with the same ones. A file
belongs to a dispatch when its session began in that dispatch's checkout after the
checkout was made. Finding it takes the first lines of other Codex sessions of
those days, for their directory only. Subagents, sessions a seat starts without a
terminal, reasoning and compaction summaries are left out. The formats are internal
to the CLIs: rows this version does not know are skipped, and the terminal remains. Codex
files that were compressed later (`.jsonl.zst`) are read too.

A program is reported idle ten seconds after its start at the earliest, because the
Core cannot confirm an earlier send. A message whose program did not start working
after it was typed is `unknown`.

## Codes the client translates

- Dispatch `fault`: `open_failed`, `not_sent`, `not_ready`, `awaiting_answer`,
  `send_unknown`, `terminal_exited`, `terminal_error`, `terminal_unreachable`.
  `not_ready` and `awaiting_answer` are waits, not failures.
- Error `code`: `bad_code`, `signed_out`, `bad_origin`, `bad_host`, `bad_type`,
  `bad_request`, `too_large`, `method`, `not_found`, `id_conflict`, `no_rule`,
  `same_seat`, `same_vendor`, `worktree_limit`, `checkout_failed`, `busy`,
  `replaced`, `already_received`, `seat_missing`, `open_failed`, `not_open`,
  `not_idle`, `not_sent`, `already_sent`, `send_unknown`,
  `terminal_unreachable`, `commit_missing`, `stale`, `no_receipt`, `no_checks`,
  `blocked_work`, `signature_required`, `invalid_dispatch`, `rejected`.
- Terminal `state`: `live`, `finished`, `unknown`.
- Extra card types: `judge` (`cand`, `verdict`, `unsigned`, `text`) and
  `receipt` (`seat`, `work`, `text`), the latter only for a receipt without a
  candidate of its own. `candidate` also carries `unsigned`.
