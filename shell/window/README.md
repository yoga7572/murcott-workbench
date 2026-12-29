# The Murcott window

An Electron main process that only opens a window. It starts the host as a child process, waits for
its port, loads one page from it, and stops it on close. It does not use `desktop/src/main` or
`desktop/out/main`, loads no remote address, and cancels every request that is not for the host.

| File | What it is |
|---|---|
| `start.sh` | Opens the window for daily use, on terminals that go on when it is closed (builds the page first when `desktop/out/window` is missing) |
| `stop.sh` | Lists the terminals that still run, then ends them and their backend |
| `install-core.sh` | Copies `herdr-core` and `murcott-term` into `<home>/bin` and writes down their hashes; `--check` compares |
| `install.mjs`, `bundle.mjs`, `programs.sh` | The copying itself, shared with the app; the bundle `herdr-core` is put in; where the two programs come from |
| `packed.mjs`, `words.mjs`, `trouble.mjs`, `as-node.mjs` | Only in Murcott.app: what `start.sh` does, the menu and its words, the page that says what went wrong, the app as Node |
| `app/` | How `tools/pack-app.sh` puts Murcott.app together |
| `backend.mjs`, `home.mjs` | What those scripts run: the backend's start and stop, and where everything is kept |
| `try.sh` | A window on a throwaway backend that ends with it |
| `build.sh`, `built-from.sh` | Builds the page into `desktop/out/window`; which commit it was built from |
| `main.mjs` | The Electron main process |
| `desk.mjs`, `preload.cjs` | What the window does for the page: links in the system browser, notifications, the Dock badge, staying awake |
| `launch-walk.mjs` | Walks start, close, open again, stop in real windows |
| `dev-host.mjs` | Earlier stand-in for the host; now only the connection spec starts it. The window starts `core/rpc/main.mjs` |
| `smoke.mjs` | Opens the window hidden and walks every navigation entry |

The page side is `desktop/src/renderer/src/web/local-main.tsx` (the entry that skips pairing) and
`runtime/client/local-runtime-connection.ts` (the plain connection to the host).

## Daily use

```sh
shell/window/install-core.sh    # once: the terminal backend and client
shell/window/start.sh           # the window; close it and the CLIs go on
shell/window/stop.sh            # ends them (asks first; --yes does not)
```

Everything is under `~/Library/Application Support/Murcott`, or the folder in `MURCOTT_HOME`: `window`
(the page's state, `desk.log`), `run` and `core` (the backend's own folders), `bin`, `bots` (the folders of
bots and rooms; `MURCOTT_BOTS_HOME` names another place, and those made already stay). The backend runs in a
session of its own, never the person's. A second `start.sh` brings the open window to the front.

- `MURCOTT_HOME` can be at most 63 bytes long: the backend's socket is in it. Keep it off the desktop,
  Documents and Downloads. launchd cannot start the backend there, and one started without launchd was
  seen being refused every file on the desktop.
- macOS asks once whether Murcott may use files on the desktop. Until that is allowed, terminals cannot read
  projects there. It asks for the backend, which gives up belonging to the window, so the backend is in a bundle
  of its own that is called Murcott: `<home>/bin/terminals/Murcott.app`, bundle id `app.murcott.terminals`. The
  answer belongs to that bundle and its ad hoc signature: the same program is never written or signed again, and
  another one makes macOS ask again. `MURCOTT_CORE` runs a program outside it, which is asked for by its file name.
- Whatever runs in a terminal asks macOS in the name of that bundle, and is ended when the bundle gives no reason.
  So it has one for everything the backend's own releases have one for: microphone, camera, calendars and so on.
  `bundle.mjs` has the words, in English and both kinds of Chinese; macOS picks by its own languages.
- Notifications: macOS refuses them (`UNErrorDomain 1`) for the unsigned Electron from `node_modules`.
  The page is told so. The Dock badge works.
- With the window closed nothing notifies and nothing keeps the computer awake; the terminals go on.

## Murcott.app

```sh
shell/window/build.sh   # the page, from a commit with nothing uncommitted beside it
tools/pack-app.sh       # makes dist/Murcott.app for this Mac
```

It needs neither this repository nor an installed Node, and can be moved. It is signed ad hoc: for this Mac only.
Everything is in the same home as above, so `start.sh`, `stop.sh` and the app reach the same terminals.

- The page must be from the commit that is packed, without uncommitted changes (`desktop/out/window/built-from`);
  `MURCOTT_PACK_ANYWAY=1` packs it all the same. About and the first line of each start in `desk.log` name the
  commit, with a `+` when it was packed with uncommitted changes.
- The page gets no microphone, camera or screen: nothing in the host takes sound, so the app gives macOS no reason for them.
- The app is its own Node. `<home>/bin/murcott-node`, written at every start, runs it as one; the hooks of the
  CLIs call that path, which stays when the app is moved.
- It installs its `herdr-core` and `murcott-term` in `<home>/bin` when they differ from what is there, and not
  while the backend runs: then the installed ones stay until it is started without one. `Resources/bin` is left
  out of the signing, which would change their content; the bundle notes the hash of the program it was made from.
- The PATH is asked from the person's login shell: git hooks and editors are found as in a terminal.
- A step that fails opens a page with what is missing and what to do, in Traditional Chinese and English; `<home>/window/desk.log` has it too. When
  the home itself cannot be written, the log is in a temporary folder that the page names.
- Quit Murcott leaves the terminals running. Stop All Terminals and Quit… lists them, asks, and ends them. These
  two and the question are in the first language set in macOS: Traditional or Simplified Chinese, else English.
- `MURCOTT_CORE` and `MURCOTT_TERM` count when it is packed, not when it is opened. The settings for tests work.
- `WALK_APP=<Murcott.app>` makes `launch-walk.mjs` walk the app.

## Commands

Never start anything here through `pnpm`: it empties `node_modules` first. The scripts call the
binaries in `desktop/node_modules/.bin` directly. Set `MURCOTT_NODE` to use another Node 24.

```sh
shell/window/build.sh                         # after changing anything under desktop/src
shell/window/start.sh                         # open the window
node shell/window/smoke.mjs <output dir>      # smoke.json, calls.jsonl, lsof.txt, screens/
cd desktop && node_modules/.bin/vitest run --config config/vitest.window.config.ts
node --test "tests/*.test.mjs"                # from the repository root
```

The smoke run exits 0 only when nothing fatal happened: no uncaught exception, no console error, no
crashed or unopened entry, no TCP peer other than 127.0.0.1, no blocked request, no process left.

## Replacing the stand-in host

`MURCOTT_HOST_SCRIPT=<file>` makes the window start another host. The window runs

    node <file> --static <page dir> --calls <calls.jsonl>

with the token in `MURCOTT_HOST_TOKEN`, and expects one line `{"port":<n>}` on stdout once it
listens. The host must exit when its stdin closes. The page is served at `/local-index.html`; the
token reaches it in the URL fragment.

Every answer carries `_meta.source`: `real`, `demo`, `tape` or `default`. The first one that is not
`real` puts a `Demo data` label in the status bar; it opens a list of methods and counts by source.
An answer without a source is not counted.

## Settings for tests

`MURCOTT_WINDOW_HIDDEN=1` keeps the window and the Dock icon away. `MURCOTT_WINDOW_STATE=<dir>` moves
the profile, `calls.jsonl` and `blocked.log` (default `<home>/window`). `MURCOTT_LANGUAGES=en,zh-Hant-TW` stands in
for the languages set in macOS; the walks and the smoke run look for English words and set it to `en`.

The opening is recorded at its start in `<window state>/first-run.json`. Meet Murcott in the Cmd+J
palette plays it again; removing that file while the app is closed makes the next visible launch due.
A hidden test run does not play automatically unless `MURCOTT_FIRST_RUN_STAGE=1` is also set;
its main window stays hidden even then.
