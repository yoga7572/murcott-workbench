# Quickstart: one sentence in the browser, Claude Code at work in a terminal

From nothing to the first task packet on this Mac. Every step says how it was
checked:

- **[run]** done on this Mac on 2026-12-22, with these commands and a temporary ROOT.
- **[source]** read in the code and the documents, not run while this page was
  written. Everything that needs a live Herdr Core or a real Claude Code is in this
  group. Correct this page the first time you do it.

You need Node 24, Git with your `user.name` and `user.email`, a Claude Code that is signed
in, and the Herdr Core binary. Without the two Git settings the commits of this page and of
the agent fail. See them with `git config --global --get-regexp '^user\.'`, and set them
with `git config --global user.name "…"` and `git config --global user.email "…"`.
Use an ordinary Terminal window. Do not start from inside a Claude Code or Codex
session: the Core hands its environment to every program it starts.

## 1. Names for this shell [run]

Run every block of this page from the top directory of the Murcott checkout.

```sh
M="$HOME/Library/Application Support/Murcott"     # ROOT: ledger, journals, checkouts
P="$HOME/murcott-try"                             # a small project to try it on
HC="/path/to/herdr-core"                          # https://github.com/herdrdev/herdr-core
node --version                                    # v24 or newer
command -v claude                                 # must print a path, not an alias
ls -l "$HC"
```

The Core is used where it is. If you want it elsewhere, copy the file: starting it
through two levels of symbolic links once hung on this Mac.

## 2. A project to work on [run]

Skip this for a project you have. It needs one commit, and a directory for notes.

```sh
mkdir -p "$P" "$P-notes"
git -C "$P" init -q -b main
printf 'hello\n' > "$P/README.md"
git -C "$P" add README.md && git -C "$P" commit -qm "start"
```

## 3. ROOT and app.json [run]

```sh
mkdir -p -m 700 "$M" "$M/core"
cat > "$M/app.json" <<EOF
{
  "project": {
    "id": "try",
    "name": "Try",
    "repo": "$P",
    "base": "main",
    "meta": "$P-notes",
    "checks": ["test -s README.md"]
  },
  "terminal": { "backend": "herdr", "socket": "$M/core.sock" },
  "checks": { "auto": true, "seconds": 600 },
  "seats": [
    { "id": "claude", "name": "Claude Code", "vendor": "anthropic", "command": ["$(command -v claude)"] }
  ]
}
EOF
```

- All paths are absolute, and `repo` and `meta` must exist. There is no credential in
  this file: Claude Code uses the login it has.
- `project.checks` are the commands the host runs on what the agent delivers, under
  your account and without a sandbox. Read *The host's checks* in
  [app-v1](app-v1.md) before you point this at a real project, or set `auto` to false.
- Keep `"vendor": "anthropic"`: with it the page finds what Claude Code says.
- ROOT must be a path without symbolic links. Its length does not matter to the app, whose
  socket is in `~/.murcott/run`. The socket of the Core is in ROOT on this page, and a
  Unix socket path has about 100 characters. The one above fits.
- For a Codex seat copy the one in [app.example.json](app.example.json), with its options:
  without them it may work and never report.

Your own project later: change `repo`, `base`, `meta` and `checks`, and start the app
again. Another `id` starts another ledger in the same ROOT.

## 4. Start the Core [source]

```sh
export HC_SESSION=murcott HC_SOCKET="$M/core.sock" XDG_STATE_HOME="$M/core"
"$HC" serve
"$HC" ls
```

| Variable | Why |
| --- | --- |
| `HC_SESSION` | A Core of its own, apart from the one your Herdr app uses |
| `HC_SOCKET` | Where it listens. The same path as `terminal.socket` in `app.json` |
| `XDG_STATE_HOME` | Where it keeps its state and logs |

`serve` comes back at once and the Core stays in the background. `ls` shows an empty
list. **Every** later `"$HC"` command needs the same three variables. Without them it
talks to your default Core, and starts one if none is running.

## 5. Start the app [run, without a Core]

```sh
node core/app.mjs "$M" 4327
```

Leave this window open. (On this Mac QQ already listens on 4310.) It prints one line:

```json
{"socket":"…/.murcott/run/0123456789abcdef.sock","url":"http://127.0.0.1:4327/#code=…"}
```

The app needs no variable of its own. Its `PATH` is what the agent gets, and
`CLAUDE_CONFIG_DIR`, if you use it, must be the same here and in step 4.

## 6. Open the page [run; the word for Herdr with a stand-in Core]

Open the whole `url`, with the part after `#`. The code works once. For a second
browser, or after you signed out, press Ctrl+C in the app's window, start it again and
open the new `url`. The bottom line should read *Connected* and *Herdr · connected*.

## 7. Say what you want

1. **[run]**, the request sent by a script and without a Core. With no task the page asks *What should get done?*. Write a
   sentence, such as "Add a line about the weather to README.md and commit it.", type `@`,
   choose Claude Code from the list, and press ⌘↵. Without that choice the page only
   records the task and starts nothing. The host records the task, makes a checkout under
   `$M/worktrees` on a branch `murcott/…`, and asks the Core for a terminal.
2. **[source]** Claude Code starts in that new directory and may ask whether you trust
   it. The row then says *Waiting for your answer*. The page cannot answer; a second
   Terminal window can. Set `M` and `HC` as in step 1, then the three variables of
   step 4:

   ```sh
   "$HC" ls            # shows the name of the terminal, such as t1
   "$HC" attach t1     # answer the question, then ctrl+\ to leave it running
   ```

3. **[source]** About ten seconds after the start, once Claude Code reports itself
   idle, the host types one line into it. The line names the task packet, a file with
   your words, the acceptance, the checkout and the checks. The row changes to
   *Working*. That is the goal of this page: *Terminal*, at the top right, or
   `"$HC" attach t1` shows the line with `Task packet:` in Claude Code.

What follows: Claude Code commits and reports with `murcott candidate` and
`murcott receipt`, the host runs the checks on that commit, and a card waits for your
decision. A synthetic program has done this whole round on a real Core in
`tests/app-real-core.test.mjs`. It has not been done with a real Claude Code yet.

## 8. Stop

```sh
# Ctrl+C in the app's window                     [run]
"$HC" server stop    # ends the Core and its programs, with the three variables [source]
```

The ledger, the checkouts and the recycle area stay in ROOT. To go on, repeat steps 1, 4, 5 and 6.

## When it does not go on

| What you see | Where to look |
| --- | --- |
| `app.json: …` and the app ends | The message names the field. [app-v1](app-v1.md) lists them |
| `EADDRINUSE` **[run]** | Another program has the port, perhaps an app that still runs: `lsof -nP -iTCP:4327 -sTCP:LISTEN`. Take another number |
| `data directory already locked` | Another app still runs on the same ROOT. Go to its window, or end it there with Ctrl+C. `lsof "$M/host/"*` shows its number. The lock ends with the program, so there is no file to delete |
| `private directory required: …` | Other users can open that folder. Run the `chmod 700` in the message |
| A line at the top of the page | Something is missing before work can start. It says what, and *Copy command* gives the repair |
| *Herdr · not reachable*, *Terminal did not open* **[run]** | The Core is not running or listens elsewhere. `ls -l "$M/core.sock"`, then step 4. Then press *Open terminal* on the row; the task is not lost |
| *Starting* for more than a minute | `"$HC" attach t1`. Claude Code may show a sign-in or a notice. The Core shows only what the program itself reports; without a report the host does not type |
| *Waiting for your answer* | The same command. Answer there |
| *The working copy was not created* | Git's own words follow |
| *All … working copies are in use* | Settings, *Working copies*: release one with nothing left to decide and nothing uncommitted. The page asks first when Git ignores files in it. The folder moves to the recycle area and is deleted after 7 days |
| A released folder is needed again | Settings, *Recycle area*: copy its path and move the folder out within 7 days. It is in `$M/recycle` |
| *Working copies … cannot be released: the recycle area … is on another disk* | Set `worktrees.parent` in `app.json` to a folder on the disk of `$M` and start the app again |
| The page asks for a code | The app was started again, or the code was used. Start it again and open the new `url` |
| No words of the agent, only the terminal | `vendor` is not `anthropic`, or `CLAUDE_CONFIG_DIR` differs between the Core and the app |
| *Host checks: Not run* | The card says why, most often uncommitted changes |

Files: the app's messages are in its own window. The Core writes
`$M/core/herdr-core/murcott/core.log`. What was handed to a dispatch is under
`$M/projects/try/dispatch/`. Do not share these: terminal output can hold secrets.
