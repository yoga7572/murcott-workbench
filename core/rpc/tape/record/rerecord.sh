#!/bin/bash
# usage: rerecord.sh SHOTS_DIR   Fresh demo state, demo host, tour, stop the host. Then run wash.mjs.
# Needs: desktop/out built with the tap (vite build --config config/vite.web.config.ts) and process-host dist.
# TAPE_CHROMIUM may point at an installed chrome-headless-shell.
set -u
T="$(cd "$(dirname "$0")" && pwd -P)"; C="$(cd "$T/../../../.." && pwd -P)"; R="$C/tape-run"; H="$T/host.sh"
NODE="${MURCOTT_NODE:-$HOME/.nvm/versions/node/v24.16.0/bin/node}"; [ -x "$NODE" ] || NODE="$(command -v node)"
[ -z "$("$H" list)" ] || { echo "processes of an earlier run are still alive; see host.sh list"; exit 1; }
rm -rf "$R/home" "$R/ud" "$R/demo" "$R/raw.jsonl"
"$T/demo.sh" && "$H" start || exit 1
"$H" cli repo add --path "$R/demo/shop" --json > "$R/cli.log"
"$H" cli terminal create --worktree "path:$R/demo/shop" --title shell --command "PS1='demo\$ ' /bin/zsh -f" --json >> "$R/cli.log"
sleep 3
"$NODE" "$T/record.mjs" "$@"; status=$?
"$H" stop $("$H" list | awk '{print $1}') | grep -v '^skipped'
exit $status
