#!/bin/bash
# The bundled desktop host is arm64 on macOS. Node-API keeps the bridge independent of Electron's ABI.
set -euo pipefail
[ "$(uname -s)" = Darwin ] || exit 0
source "$(dirname "${BASH_SOURCE[0]}")/../env.sh"
include="$("$MURCOTT_NODE" -p 'require("node:path").resolve(process.execPath, "../../include/node")')"
xcrun clang -arch arm64 -fobjc-arc -O2 -bundle -undefined dynamic_lookup -I"$include" \
  -framework AppKit -framework QuartzCore "$repo/shell/window/opening/backdrop.m" -o "$1"
