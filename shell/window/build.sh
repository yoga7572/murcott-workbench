#!/bin/bash
# Builds the window's page into desktop/out/window.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
cd "$repo/desktop"
exec "$bin/vite" build --config config/vite.window.config.ts "$@"
