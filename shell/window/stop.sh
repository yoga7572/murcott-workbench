#!/bin/bash
# Ends Murcott's terminals and the backend they live in. Lists what still runs first; at a terminal it
# asks before it ends anything (--yes: does not ask). Closing the window ends nothing, this does.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
exec "$MURCOTT_NODE" "$repo/shell/window/backend.mjs" stop "$@"
