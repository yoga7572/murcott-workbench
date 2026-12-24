#!/bin/bash
# Copies the two programs the terminals need into <home>/bin and writes down what was copied.
#   shell/window/install-core.sh           from MURCOTT_CORE and MURCOTT_TERM, or the places below
#   shell/window/install-core.sh --check   compares what is there with what was written down
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
home="${MURCOTT_HOME:-$HOME/Library/Application Support/Murcott}"
if [ "${1:-}" = --check ]; then cd "$home/bin"; exec shasum -a 256 -c SHA256SUMS; fi
source "$repo/shell/window/programs.sh"
umask 077
exec "$MURCOTT_NODE" "$repo/shell/window/install.mjs" "$core" "$term"
