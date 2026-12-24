#!/bin/bash
# Runs every check against a Core of its own, in a scratch folder with nothing
# of the user's environment, then stops it.
#   MURCOTT_HERDR_CORE=/path/to/herdr-core ./check.sh [cargo test filter]
# With MURCOTT_CHECK_CLAUDE=/path/to/claude it also draws the unmodified,
# signed-out CLI through `attach` inside tmux. OUT keeps its screens.
set -euo pipefail
cd "$(dirname "$0")"
core=${MURCOTT_HERDR_CORE:?path to the herdr-core executable}
root=$(mktemp -d /tmp/mt.XXXXXX); root=$(cd "$root" && pwd -P)
out=${OUT:-$root/out}
mkdir -p "$root"/{home,run,state,config,tmp} "$out"
clean=(env -i HOME="$root/home" PATH=/usr/bin:/bin:/usr/sbin:/sbin SHELL=/bin/sh LANG=en_US.UTF-8
  TMPDIR="$root/tmp" HC_SESSION=t XDG_RUNTIME_DIR="$root/run" XDG_STATE_HOME="$root/state" XDG_CONFIG_HOME="$root/config")
tm=(env -i PATH=/usr/bin:/bin TERM=xterm-256color LANG=en_US.UTF-8 "$(command -v tmux || echo tmux)" -f /dev/null -S "$root/tmux")
finish() {
  "${tm[@]}" kill-server 2>/dev/null || true
  "${clean[@]}" "$core" server stop >/dev/null 2>&1 || true
  rm -rf "$root"
}
trap finish EXIT
uptime
"${clean[@]}" "$core" --version
"${clean[@]}" "$core" server start >/dev/null
export MURCOTT_TERM_SOCKET="$root/run/herdr-core/t.sock"
TMPDIR="$root/tmp" cargo test -j 2 -- --include-ignored --nocapture --test-threads=1 "$@"

screen() { "${tm[@]}" capture-pane -p -t v; }
until_screen() { for _ in $(seq 300); do screen | grep -qE "$1" && return; sleep 0.2; done; screen; echo "never saw: $1"; return 1; }
if [ $# = 0 ] && command -v tmux >/dev/null; then
  term=$PWD/target/debug/murcott-term
  echo "== a person at attach, inside tmux"
  "$term" run --cwd "$root/tmp" --label hand --size 80x24 -- /bin/sh >/dev/null
  # The outer shell shows afterwards whether the terminal was put back.
  "${tm[@]}" new-session -d -s v -x 90 -y 25 /bin/sh
  "${tm[@]}" send-keys -t v "PS1='outer> '; $term --socket $MURCOTT_TERM_SOCKET attach hand" Enter
  until_screen 'sh-.*\$ ?$'
  "${tm[@]}" send-keys -t v 'echo typed-$((40+2)); stty size' Enter
  until_screen '^25 90'; screen | grep -q '^typed-42'
  "${tm[@]}" resize-window -t v -x 100 -y 30
  sleep 1; "${tm[@]}" send-keys -t v 'clear; stty size' Enter
  until_screen '^30 100'
  "${tm[@]}" send-keys -t v C-]
  until_screen 'detached; t[0-9a-z]+ keeps running'
  "${tm[@]}" send-keys -t v 'stty -a | grep -o " icanon"' Enter
  until_screen '^ icanon'
  screen | tee "$out/hand.txt"
  if [ -n "${MURCOTT_CHECK_CLAUDE:-}" ]; then
    echo "== the unmodified claude, signed out, in an empty home"
    mkdir "$root/home/.claude"
    # The config folder variable also keeps it off this user's keychain entry.
    "$term" run --cwd "$root/tmp" --label claude --size 100x30 --env CLAUDE_CONFIG_DIR="$root/home/.claude" \
      --env DISABLE_AUTOUPDATER=1 --env CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1 -- "$MURCOTT_CHECK_CLAUDE" >/dev/null
    "${tm[@]}" send-keys -t v "clear; $term --socket $MURCOTT_TERM_SOCKET attach claude" Enter
    until_screen 'Choose the text style|text style|Select login method'
    screen | tee "$out/claude.txt"
    "${tm[@]}" send-keys -t v Down
    until_screen '❯ .*Dark mode$' && echo "the down key moved the selection"
    "${tm[@]}" send-keys -t v C-]
    until_screen 'detached; t[0-9a-z]+ keeps running'
    "$term" kill claude >/dev/null
  fi
  echo "== the Core restarts under an attached view"
  pid() { "$term" list | grep '"murcott_term":"hand"' | grep -oE '"pid":[0-9]+' | tail -1; }
  before=$(pid)
  "${tm[@]}" send-keys -t v "clear; $term --socket $MURCOTT_TERM_SOCKET attach hand" Enter
  until_screen '^30 100'
  "${clean[@]}" "$core" server restart >/dev/null
  until_screen 'lost the Core'
  "${tm[@]}" send-keys -t v "clear; $term --socket $MURCOTT_TERM_SOCKET attach hand" Enter
  until_screen '^30 100'
  echo "attached again; before $before, after $(pid)"; [ "$before" = "$(pid)" ]
  "$term" kill hand >/dev/null
fi
echo "all checks passed"; uptime
