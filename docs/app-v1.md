# Running the app v1

`node core/app.mjs ROOT [PORT]` serves [ui-v1](ui-v1.md). Node 24, no install.
The first start, step by step, is in [quickstart](quickstart.md). ROOT is a private
directory (0700). It holds `app.json`, the ledger, the dispatch journal and the recycle area. The socket is
elsewhere, under a short name in `~/.murcott/run` ([host-v1](host-v1.md)), so ROOT may
have a long path. Directories Murcott makes are 0700. One that existed before and is open
to others is refused, with the `chmod` that closes it, and never changed. Start the app before or after the terminal backend; `state`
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
  5). Only checkouts a seat can write in count. When it is full, a dispatch that needs a
  new one answers `worktree_limit`. Keep `parent` on the same disk as ROOT: a copy is
  released by moving it into ROOT. See *Working copies* below.
- `terminal`: `backend` names a file in `core/terminal/`; `socket` is its endpoint.
- `seats`: `id`, `name`, `vendor`, `command` (argv, absolute executable) and an
  optional `path`. The default PATH is the one the app was started with.
- `checks` (optional): `auto` (default true) and `seconds` per command (default 600).

## Before work starts

At the start, and again before each dispatch, the app looks at the folder for working
copies, the base commit, the program of each seat, the terminal backend, the places left,
and whether a Codex seat can report (below). The page lists everything that is missing at
once. A dispatch that cannot start is refused with its reason before it is recorded.

## A Codex seat

Codex passes on the environment to the commands it runs as your own Codex settings say
(`shell_environment_policy`). If they drop the four `MURCOTT_` variables, the seat works
but `murcott receipt` cannot report. `app.example.json` puts the way through on the
command line of the seat, so your own `~/.codex/config.toml` stays as it is:

- `inherit="all"` with `include_only`: the listed names and no others. Never write
  `inherit="all"` alone. It hands every variable of your shell to the agent's commands.
- `ignore_default_excludes=true`: else a name with `TOKEN` in it is dropped first. True is
  the documented default; it is written out because your own settings may say false.
- `-s workspace-write` with `network_access=true`: the report goes through a Unix socket.
  This also lets the commands of the agent reach the network. Whether a narrower setting is
  enough is not known.

**Known, and left as it is in 0.1:** `-c` and `include_only` are the old way to write this.
The keys and `-c key=value` are from the Codex configuration reference and
`codex --help` of 0.179.0. That help calls `-c` deprecated, and the reference calls
`include_only` legacy in favour of `filters`; both still work there. A `filters` table in
your own settings may clash with `include_only`. If you want settings apart from your own,
put `/usr/bin/env CODEX_HOME=/absolute/dir` before the program. That directory needs a login
of its own, and the app must be started with the same `CODEX_HOME` to find what Codex says.

To find out, the app runs `codex sandbox` with the same options and a shell that prints
which of the four names it sees, with dummy values, no model and no session. When they are
missing, dispatch answers `seat_env_blocked`. No answer is shown as `seat_env_unknown` and
blocks nothing. **Not verified:** a whole round of a real Codex with this command. The
tests use a stand-in for `codex`.

## Working copies

- **Redo.** Work you returned goes on in the same working copy and in another terminal.
  The later round of the line takes over the checkout of the earlier one, on the same
  branch, with whatever was left there, and starts its own program with its own credential.
  A credential enters a terminal only when that starts, so the earlier terminal cannot be
  used again. Its program must be idle or gone; else the answer is `tree_in_use`. It stays
  open, and the page marks it *Earlier round*. What you type into it yourself still acts on
  the same files.
- **Review.** A reviewer gets a read-only export. It takes no place. The app moves it to
  the recycle area when the receipt is in, or another reviewer took over, and the program is idle, at the
  latest two minutes after. Which folder is a review copy is in the journal of the
  dispatch. What the reviewer makes in it, a `.git` for example, changes nothing: it goes
  too, and still takes no place. So does a folder that appears later in the same place.
- **Release.** You can give up the checkout of a dispatch when nothing about it is left to
  decide and nobody works in it. That is after a verdict, or when the seat reported it
  blocked before it submitted a candidate. The folder moves to the recycle area and Git
  forgets it as a worktree. The branch stays, with every commit on it. A program still open
  there goes on in the moved folder, so end it in its terminal. The next round of that line starts in a new
  checkout from the last candidate, or from `project.base` when there is none.

Before a release the host looks at three things itself. They stop what is plainly
unfinished. They are not what keeps files from being lost; the recycle area is.

| In the working copy | Answer |
| --- | --- |
| A change that is in no commit, or an untracked file | `tree_dirty` |
| A file marked `assume-unchanged` or `skip-worktree`, changed or not. Git does not report changes of such a file, and any seat can set the mark. Except an absent skip-worktree path that Git’s active sparse rules exclude | `tree_marked`, with the number and the first name |
| Files Git ignores, such as `.env` or installed dependencies | `ignored_files`, with their number `n` |

The first two you have to clear up in the folder. For the third the page asks: it says how
many files go to the recycle area, and goes on when you agree. The answer carries that
number, so a file that came later is asked about again.

A check tests the exported commit. Its result stays with that commit. The separate
`checkoutAtFinish` observation is `matches`, `released`, a refusal reason or null
(no recorded observation). Recorded observations survive a host restart; they are not a live filesystem watch.
Marked index entries prevent a clean result. As with release, Git status cannot see
all files or changes hidden by repository settings.

### The recycle area

The host never deletes a working copy or a review copy that a seat was given. It renames
the whole folder into `ROOT/recycle`, so everything in it is still there: files in the
folder of a submodule, changes hidden from Git by a setting, a file written a moment after
the look.

- **What is there.** `recycle/ID/NAME` is the folder and `recycle/ID/item.json` says which
  dispatch it was made for, when it moved and where it was. Settings lists each with its
  source, time, size and present path. The size is what `du` counts when the item is first
  listed; it is not measured again.
- **Recovery inventory.** Before moving anything, inspect both `path` and `modules`
  in the recycle item. If modules is not null, copy that entire directory as well.
  On separate disks the module stores stay under the common Git directory in
  `murcott-recovered/ID/modules`; this external backup does not expire. Local HEAD
  reflog commits and worktree refs are pinned under `refs/murcott/recovered/ID/`.
  The owner can remove those pins and external backups after verifying recovery.
  A folder and its item.json alone do not establish ownership for expiry. Old
  unregistered items are left alone for manual recovery.
- **Taking something back.** Copy what you need, or move the folder out; the host then
  forgets the item. It is plain files: Git no longer knows the folder, so for the history
  use the branch in the repository. The repositories of initialized submodules lie beside
  it. `git --git-dir=ROOT/recycle/ID/modules/NAME --work-tree=. log` reads one.
- **When it is deleted.** Seven days after it moved, by the clock of this computer, or when
  you press *Empty now* and confirm. That deletes the items that were on your screen and no
  later one. Only a signed-in page can do it, not a seat through the host. A seat runs under
  your account, though, and its own shell commands can reach the folder like any other.
- **Same disk only.** Moving is one rename. When `worktrees.parent` is on another disk than
  ROOT, a release answers `recycle_elsewhere` and nothing happens to the copy. The page says
  so at the top beforehand; work can still be handed over. Finished review copies then stay
  where they are.
- **Disk space.** Released copies still use the disk until they are deleted.
- **When a step fails** the folder goes back to its place and the reason is shown. A move that a stopped
  host cut short is finished after the next start. A folder in `recycle` without `item.json`
  is not the host's: it is neither listed nor deleted.

### Known, and left as it is in 0.1

- **Sparse checkout.** Checks and release allow an absent skip-worktree entry only when
  Git's active sparse rules exclude it (cone or non-cone). Other marks still block both.
  Git must support `sparse-checkout check-rules`; unverifiable marks are refused.
- **Older recovery data.** When no legacy entries exist, `/ui/state` returns only `days`
  and `items` under `recycle`; the `legacy` key is absent. When entries exist,
  `recycle.legacy` lists them separately from timed items. Neither Empty now nor expiry
  deletes them; inspect the listed paths manually.
- **A new terminal for each round.** Going on in the earlier terminal needs a way to give a
  running program a new credential. There is none yet.
- **Half-made copies.** An export for a reviewer that was cut short while it was being made,
  and that no seat was given, is deleted and made again. It does not go to the recycle area.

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
- **Limits.** Each command has `checks.seconds`. Then its process group is killed. A
  program that opened a session of its own (`setsid`, a daemon) is not in that group and
  goes on running. One candidate is checked at a time.
- **Not run.** A candidate with uncommitted content, by the seat's own word or by what the
  host sees in the checkout, or one that is not the commit the checkout stands at, is
  recorded as `skipped` with the reason, and never shown as passed. After a release the
  branch stands for the checkout.
- **Restart.** A run that a stopped host cut short is not recorded and starts over. A
  host that was killed can leave a `murcott-check-` directory, and a command still
  running in it.

**Why it starts by itself.** Handing work over is your explicit action, and the commands
are part of what you hand over: running them carries that dispatch out. It decides
nothing, accepts nothing and reaches nobody. A mandate is for steps no dispatch asked
for. With `"checks": {"auto": false}` nothing runs until you press *Run checks*.

**What it is not.** This is no sandbox. The commands execute the candidate's code under
your account, without the permission prompts of the seat's CLI. That code can read your
files by their full path, and the environment of your other running programs, for example
with `ps -E`: the seat's credential, and any key you exported before you started them. The
four variables above say only what the app itself passes on. The candidate can also change its own tests: a pass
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
  A start that failed for another reason has the error code of that reason here.
- Error `code`: the list in `core/refusals.mjs`. A test holds it against the source and
  against the words in the three languages. `rejected` is an error nobody foresaw; the
  page then shows `error` as the host wrote it.
- Terminal `state`: `live`, `finished`, `unknown`.
- Extra card types: `judge` (`cand`, `verdict`, `unsigned`, `text`) and
  `receipt` (`seat`, `work`, `text`), the latter only for a receipt without a
  candidate of its own. `candidate` also carries `unsigned`.
