#!/bin/bash
# usage: host.sh start|list|stop PID...   Demo data host for recording, bound to 127.0.0.1 only.
# Isolated home and profile in <clone>/tape-run. No accounts, no agent CLIs. Never runs `pair`.
T="$(cd "$(dirname "$0")" && pwd -P)"; C="$(cd "$T/../../../.." && pwd -P)"; R="$C/tape-run"; PORT="${TAPE_PORT:-9541}"
NODE="${MURCOTT_NODE:-$HOME/.nvm/versions/node/v24.16.0/bin/node}"; [ -x "$NODE" ] || NODE="$(command -v node)"
list(){ ps axo pid=,ppid=,command= | awk -v r="$R/" 'index($0,r) && $0 !~ /awk|host\.sh/'; }
case $1 in
 start)
  lsof -nP -iTCP:$PORT -sTCP:LISTEN && { echo "port $PORT is taken"; exit 1; }
  mkdir -p "$R/home" "$R/ud"; chmod 700 "$R" "$R/home" "$R/ud"; printf "HOST=demo\nPROMPT='demo$ '\n" > "$R/home/.zshrc"
  # The host looks for agent CLIs in /opt/homebrew/bin and friends and runs `--version` on what it finds, whatever PATH
  # says. Deny that at the OS level, together with any write to the real agent configs and any Keychain lookup.
  cat > "$R/host.sb" <<SB
(version 1)
(allow default)
(deny process-exec* (subpath "/opt") (subpath "/usr/local") (subpath "/Applications") (literal "/usr/bin/security"))
(allow process-exec* (subpath "/Applications/Xcode.app"))
(allow process-exec* (literal "/bin/ps") (with no-sandbox))
(deny network-outbound (remote ip "*:*"))
(allow network-outbound (remote ip "localhost:*"))
(deny file-read* file-write* (subpath "$HOME/.claude") (literal "$HOME/.claude.json") (subpath "$HOME/.codex") (subpath "$HOME/.codex-chatgpt") (subpath "$HOME/.grok"))
SB
  cd "$C/desktop" || exit 1
  # Chromium cannot nest its own sandbox inside sandbox-exec, hence ELECTRON_DISABLE_SANDBOX.
  nohup /usr/bin/sandbox-exec -f "$R/host.sb" /usr/bin/env -i ELECTRON_DISABLE_SANDBOX=1 PATH="$(dirname $NODE):/usr/bin:/bin:/usr/sbin:/sbin" LANG=en_US.UTF-8 TERM=xterm-256color USER=demo LOGNAME=demo SHELL=/bin/zsh TMPDIR="$TMPDIR" HOME="$R/home" NODE_ENV=production \
   DO_NOT_TRACK=1 MURCOTT_TELEMETRY_DISABLED=1 MURCOTT_USER_DATA_PATH="$R/ud" MURCOTT_DEV_USER_DATA_PATH="$R/ud" MURCOTT_E2E_USER_DATA_DIR="$R/ud" MURCOTT_E2E_HOME_DIR="$R/home" MURCOTT_E2E_HEADLESS=1 MURCOTT_PROJECTS_DIR="$R/ud/projects" MURCOTT_DISABLE_MACOS_LOGIN_SHELL=1 \
   MURCOTT_DEV_CLI_INVOCATION=1 MURCOTT_APP_EXECUTABLE="$C/desktop/node_modules/.bin/electron" MURCOTT_APP_EXECUTABLE_NEEDS_APP_ROOT=1 \
   "$NODE" "$C/desktop/out/cli/index.js" serve --bind 127.0.0.1 --port $PORT --pairing-address 127.0.0.1 --json > "$R/serve.log" 2>&1 < /dev/null &
  echo $! > "$R/serve.pid"
  chmod 600 "$R/serve.log"
  for i in $(seq 600); do grep -q 'murcott://pair' "$R/serve.log" && break; kill -0 "$(cat "$R/serve.pid")" 2>/dev/null || break; sleep 1; done
  (umask 077; grep -oE 'murcott://pair[^" ]*' "$R/serve.log" | head -1 > "$R/pair.txt")
  [ -s "$R/pair.txt" ] || { echo "no pairing link; see $R/serve.log"; exit 1; }
  lsof -nP -iTCP:$PORT -sTCP:LISTEN;;
 cli) shift; cd "$C/desktop" || exit 1
  exec env -i PATH="$(dirname $NODE):/usr/bin:/bin:/usr/sbin:/sbin" USER=demo LOGNAME=demo TMPDIR="$TMPDIR" HOME="$R/home" DO_NOT_TRACK=1 MURCOTT_TELEMETRY_DISABLED=1 \
   MURCOTT_USER_DATA_PATH="$R/ud" MURCOTT_DEV_CLI_INVOCATION=1 MURCOTT_APP_EXECUTABLE="$C/desktop/node_modules/.bin/electron" MURCOTT_APP_EXECUTABLE_NEEDS_APP_ROOT=1 \
   "$NODE" "$C/desktop/out/cli/index.js" "$@";;
 list) list | cut -c1-220;;
 stop) shift
  for p; do if list | awk '{print $1}' | grep -qx "$p"; then kill "$p"; else echo "skipped $p: not part of this run"; fi; done
  sleep 8; for p; do list | awk '{print $1}' | grep -qx "$p" && kill -9 "$p"; done; sleep 1; echo "still running:"; list | cut -c1-220;;
esac
