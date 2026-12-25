#!/bin/bash
# Opens the Murcott window on a real terminal backend of its own, for trying it by hand: projects,
# terminals, bots and group chats with the CLIs installed on this machine. The backend lives in a
# folder of its own and is stopped when the window closes; nothing is started in the home folder.
#   shell/window/try.sh            state is kept in desktop/out/try-state between runs
#   MURCOTT_TRY_STATE=<dir> …      keep it somewhere else
#   MURCOTT_BOTS_HOME=<dir> …      where new bots and rooms get their folders (default: as start.sh)
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
core="${MURCOTT_CORE:-$HOME/Documents/Codex/2026-12-21/agent-workbench/work/bin/herdr-core}"
term="$repo/shell/term/target/debug/murcott-term"
[ -x "$core" ] || { echo "terminal backend not found: $core (set MURCOTT_CORE)"; exit 1; }
[ -x "$term" ] || { echo "murcott-term is not built: $term"; exit 1; }
[ -f "$repo/desktop/out/window/local-index.html" ] || "$repo/shell/window/build.sh"
state="${MURCOTT_TRY_STATE:-$repo/desktop/out/try-state}"
mkdir -p "$state"
# A socket path has to stay short, so the backend's own folders are under the system's temporary one.
run="$(mktemp -d /tmp/murcott-try.XXXXXX)"
mkdir -m 700 "$run/run" "$run/state" "$run/config"
backend() { HC_SESSION=mtry XDG_RUNTIME_DIR="$run/run" XDG_STATE_HOME="$run/state" XDG_CONFIG_HOME="$run/config" "$core" "$@"; }
backend server start >/dev/null
trap 'backend server stop >/dev/null 2>&1 || true; rm -rf "${run:?}"' EXIT
# Bots and rooms get their folders under one place the person can trust once for all their CLIs.
# A state that already has bots keeps the folders they were given.
MURCOTT_BOTS_HOME="$("$MURCOTT_NODE" "$repo/shell/window/backend.mjs" bots)" \
MURCOTT_WORKSPACES_HOME="$("$MURCOTT_NODE" "$repo/shell/window/backend.mjs" workspaces)" \
  MURCOTT_WINDOW_STATE="$state" MURCOTT_CORE_SOCKET="$run/run/herdr-core/mtry.sock" MURCOTT_TERM="$term" \
  "$bin/electron" "$repo/shell/window/main.mjs"
