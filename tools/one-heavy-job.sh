#!/bin/zsh
# Runs one heavy command (a full test run, a build) at a time on this Mac.
#
# Usage: tools/one-heavy-job.sh <command> [args...]
#
# Every Murcott checkout and worktree shares one lock, so two of them never run
# a full test suite together. The command also waits while the processors have
# little idle time left, and runs at low priority. Idle time is measured, not the
# load average: with many mostly-sleeping helper processes open this Mac shows a
# load of 25 to 30 while half of its processor time is idle (seen 2026-12-24).
#
# MURCOTT_HEAVY_LOCK    lock directory (default: /tmp/murcott-heavy-job.lock)
# MURCOTT_HEAVY_IDLE    least idle processor time, in percent, to start at (default: 30)
# MURCOTT_HEAVY_WAIT    longest wait in seconds before giving up (default: 3600)

set -u
if [ $# -eq 0 ]; then
  echo "usage: $0 <command> [args...]" >&2
  exit 64
fi

lock="${MURCOTT_HEAVY_LOCK:-/tmp/murcott-heavy-job.lock}"
# Called by the very job that holds the lock: waiting would be waiting for itself.
if [ -n "${MURCOTT_HEAVY_HELD:-}" ] && [ "$(cat "$lock/pid" 2>/dev/null)" = "$MURCOTT_HEAVY_HELD" ]; then
  exec "$@"
fi
min_idle="${MURCOTT_HEAVY_IDLE:-30}"
max_wait="${MURCOTT_HEAVY_WAIT:-3600}"
waited=0
told=""

say_once() {
  if [ "$told" != "$1" ]; then
    echo "one-heavy-job: $1" >&2
    told="$1"
  fi
}

while :; do
  if mkdir "$lock" 2>/dev/null; then
    echo "$$" > "$lock/pid"
    idle="$(top -l 2 -n 0 -s 2 | awk '/^CPU usage/ {v=$7} END {print int(v)}')"
    if [ "${idle:-0}" -ge "$min_idle" ]; then
      break
    fi
    rm -rf "${lock:?}"
    say_once "waiting, ${idle:-0}% of processor time is idle, under $min_idle%"
  else
    holder="$(cat "$lock/pid" 2>/dev/null || true)"
    if [ -n "$holder" ] && ! kill -0 "$holder" 2>/dev/null; then
      rm -rf "${lock:?}"
      continue
    fi
    say_once "waiting, another heavy job is running (pid ${holder:-unknown})"
  fi
  if [ "$waited" -ge "$max_wait" ]; then
    echo "one-heavy-job: gave up after ${waited}s" >&2
    exit 75
  fi
  sleep 5
  waited=$((waited + 5))
done

trap 'rm -rf "${lock:?}"' EXIT INT TERM
MURCOTT_HEAVY_HELD=$$ nice -n 10 "$@"
