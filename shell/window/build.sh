#!/bin/bash
# Builds the window's page into desktop/out/window, and writes down there what it was built from.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
from="$("$repo/shell/window/built-from.sh" now)"
cd "$repo/desktop"
"$bin/vite" build --config config/vite.window.config.ts "$@"
bash "$repo/shell/window/opening/build.sh" "$repo/desktop/out/window/opening.node"
"$repo/shell/window/built-from.sh" write "$from"
