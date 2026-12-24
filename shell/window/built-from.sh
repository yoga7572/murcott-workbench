#!/bin/bash
# Which commit the page in desktop/out/window was built from, so that no old page is packed.
#   built-from.sh now              prints the commit, and `clean` or `changed` for the files beside it
#   built-from.sh write <words>    build.sh: writes down what `now` said when the build began
#   built-from.sh check            fails, with what to do, unless the page is from this commit without changes
set -euo pipefail
repo="${MURCOTT_BUILT_REPO:-$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)}"
file="$repo/desktop/out/window/built-from"
now() {
  local commit changes
  commit="$(git -C "$repo" rev-parse HEAD 2>/dev/null)" && changes="$(git -C "$repo" status --porcelain)" || { echo "unknown changed"; return; }
  echo "$commit $([ -z "$changes" ] && echo clean || echo changed)"
}
case "${1:-}" in
  now) now ;;
  write) echo "$2" > "$file" ;;
  check)
    was="" state="" at="$(now)"; at="${at% *}"
    [ ! -f "$file" ] || read -r was state < "$file"
    if [ -z "$was" ]; then why="it is not written down what the page was built from"
    elif [ "$was" = unknown ]; then why="the page was built outside a git repository"
    elif [ "$was" != "$at" ]; then why="the page is from ${was:0:9}, and this is ${at:0:9}"
    elif [ "$state" != clean ]; then why="the page was built with changes that were not committed"
    else exit 0; fi
    echo "murcott: $why. Build it again with shell/window/build.sh, or set MURCOTT_PACK_ANYWAY=1 to pack it as it is." >&2
    [ "${MURCOTT_PACK_ANYWAY:-}" = 1 ] ;;
  *) echo "usage: built-from.sh now|write <words>|check" >&2; exit 64 ;;
esac
