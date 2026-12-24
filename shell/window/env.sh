# Sourced by the scripts here. Never goes through pnpm: it empties node_modules first.
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
bin="$repo/desktop/node_modules/.bin"
# Node 24 is needed (node:sqlite). The version manager's copy when it is there, else the one on PATH.
MURCOTT_NODE="${MURCOTT_NODE:-$HOME/.nvm/versions/node/v24.16.0/bin/node}"
[ -x "$MURCOTT_NODE" ] || MURCOTT_NODE="$(command -v node)"
export MURCOTT_NODE
export PATH="$(dirname "$MURCOTT_NODE"):$PATH"
