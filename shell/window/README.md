# The Murcott window

An Electron main process that only opens a window. It starts the host as a child process, waits for
its port, loads one page from it, and stops it on close. It does not use `desktop/src/main` or
`desktop/out/main`, loads no remote address, and cancels every request that is not for the host.

| File | What it is |
|---|---|
| `start.sh` | Opens the window for daily use, on terminals that go on when it is closed (builds the page first when `desktop/out/window` is missing) |
| `stop.sh` | Lists the terminals that still run, then ends them and their backend |
| `install-core.sh` | Copies `herdr-core` and `murcott-term` into `<home>/bin` and writes down their hashes; `--check` compares |
| `backend.mjs`, `home.mjs` | What those scripts run: the backend's start and stop, and where everything is kept |
| `try.sh` | A window on a throwaway backend that ends with it |
| `build.sh` | Builds the page into `desktop/out/window` |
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
(the page's state, `desk.log`), `run` and `core` (the backend's own folders), `bin`. The backend runs in a
session of its own, never the person's. A second `start.sh` brings the open window to the front.

- `MURCOTT_HOME` can be at most 63 bytes long: the backend's socket is in it. Keep it off the desktop,
  Documents and Downloads. launchd cannot start the backend there, and one started without launchd was
  seen being refused every file on the desktop.
- macOS asks once whether `herdr-core` may use files on the desktop. Until that is allowed, terminals
  cannot read projects there. The answer belongs to the path of the program.
- Notifications: macOS refuses them (`UNErrorDomain 1`) for the unsigned Electron from `node_modules`.
  The page is told so. The Dock badge works.
- With the window closed nothing notifies and nothing keeps the computer awake; the terminals go on.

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
the profile, `calls.jsonl` and `blocked.log` (default `<home>/window`).
