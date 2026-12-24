#!/bin/bash
# Copies the two programs the terminals need into <home>/bin and writes down what was copied.
#   shell/window/install-core.sh           from MURCOTT_CORE and MURCOTT_TERM, or the places below
#   shell/window/install-core.sh --check   compares what is there with what was written down
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/env.sh"
home="${MURCOTT_HOME:-$HOME/Library/Application Support/Murcott}"
if [ "${1:-}" = --check ]; then cd "$home/bin"; exec shasum -a 256 -c SHA256SUMS; fi
core="${MURCOTT_CORE:-$HOME/Documents/Codex/2026-12-21/agent-workbench/work/bin/herdr-core}"
term="${MURCOTT_TERM:-$repo/shell/term/target/debug/murcott-term}"
for file in "$core" "$term"; do [ -x "$file" ] || { echo "not there, or cannot be run: $file" >&2; exit 1; }; done
umask 077
mkdir -p "$home/bin"
# Under another name first: a program that runs now keeps its file.
cp "$core" "$home/bin/herdr-core.new"; mv -f "$home/bin/herdr-core.new" "$home/bin/herdr-core"
cp "$term" "$home/bin/murcott-term.new"; mv -f "$home/bin/murcott-term.new" "$home/bin/murcott-term"
cd "$home/bin"
shasum -a 256 herdr-core murcott-term > SHA256SUMS
echo "$home/bin"; cat SHA256SUMS
