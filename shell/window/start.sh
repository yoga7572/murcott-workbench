#!/bin/bash
# Opens the Murcott window. Builds the page first when it is missing.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
[ -f "$repo/desktop/out/window/local-index.html" ] || "$repo/shell/window/build.sh"
exec "$bin/electron" "$repo/shell/window/main.mjs"
