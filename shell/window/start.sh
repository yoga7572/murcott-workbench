#!/bin/bash
# Opens Murcott for the day: the window, on terminals that go on when it is closed. Open it again and
# the same tabs are there. shell/window/stop.sh ends the terminals.
#   MURCOTT_HOME=<dir> …       where everything is kept (default ~/Library/Application Support/Murcott)
#   MURCOTT_CORE, MURCOTT_TERM the two programs, when they are not in <home>/bin (install-core.sh)
#   MURCOTT_BOTS_HOME=<dir> …  where new bots and rooms get their folders (default <home>/bots)
# Arguments go to Electron.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
backend="$repo/shell/window/backend.mjs"
socket="$("$MURCOTT_NODE" "$backend" start)"
MURCOTT_TERM="$("$MURCOTT_NODE" "$backend" term)"
MURCOTT_BOTS_HOME="$("$MURCOTT_NODE" "$backend" bots)"
MURCOTT_WORKSPACES_HOME="$("$MURCOTT_NODE" "$backend" workspaces)"
[ -f "$repo/desktop/out/window/local-index.html" ] || "$repo/shell/window/build.sh"
export MURCOTT_TERM MURCOTT_CORE_SOCKET="$socket" MURCOTT_BOTS_HOME MURCOTT_WORKSPACES_HOME
exec "$bin/electron" "$@" "$repo/shell/window/main.mjs"
