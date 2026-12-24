# Sourced after env.sh: where the two programs for the terminals come from, for install-core.sh and tools/pack-app.sh.
core="${MURCOTT_CORE:-$HOME/Documents/Codex/2026-12-21/agent-workbench/work/bin/herdr-core}"
term="${MURCOTT_TERM:-$repo/shell/term/target/debug/murcott-term}"
for file in "$core" "$term"; do [ -x "$file" ] || { echo "not there, or cannot be run: $file" >&2; exit 1; }; done
