#!/bin/zsh
# What must not be in this repository before any of it is pushed to a public place.
#
# Usage: tools/check-public.sh [<commit>]     (default: HEAD; only tracked files are read)
#
# 1. The name of the workbench this one was measured against, anywhere but the
#    notice of third-party licences.
# 2. Anything shaped like a credential.
# 3. The home folder or login name of whoever runs this.
#
# Prints file:line for each finding, never the matched text of a credential.
# Exit 0 when clean, 1 when not.

set -u
cd "$(dirname "$0")/.." || exit 2
at="${1:-HEAD}"
bad=0

# Written in two halves so that this file passes its own first check.
name="or""ca"
found="$(git grep -n -i -I "$name" "$at" -- . ':!THIRD_PARTY.md' ':!LICENSE*' | cut -d: -f2,3)"
if [ -n "$found" ]; then
  echo "the other workbench's name, in $(echo "$found" | cut -d: -f1 | sort -u | wc -l | tr -d ' ') files:"
  echo "$found" | cut -d: -f1 | sort | uniq -c | sed 's/^/  /'
  bad=1
fi

# A key begins a word: "task-…" and "desk-…" in long file names are not keys.
secret='(^|[^A-Za-z0-9_-])(sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16}|xox[abpr]-[0-9A-Za-z-]{20,})|-----BEGIN [A-Z ]*PRIVATE KEY'
# tools/check-public.allow names the files whose stand-in values were looked at one by one.
found="$(git grep -n -I -E "$secret" "$at" -- . | cut -d: -f2,3 | grep -v -F -f <(sed 's/$/:/' tools/check-public.allow))"
if [ -n "$found" ]; then
  echo "shaped like a credential (text not shown):"
  echo "$found" | sed 's/^/  /'
  bad=1
fi

me="$(id -un)"
found="$(git grep -n -I -F -e "/Users/$me" -e "/home/$me" "$at" -- . | cut -d: -f2,3)"
if [ -n "$found" ]; then
  echo "this machine's home folder:"
  echo "$found" | sed 's/^/  /'
  bad=1
fi

[ "$bad" -eq 0 ] && echo "check-public: clean at $(git rev-parse --short "$at")"
exit "$bad"
