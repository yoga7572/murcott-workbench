/** Leads PATH with the managed WSL CLI after startup files ran; an unusable CLI only warns. */
export const WSL_MANAGED_CLI_PATH_RESTORE = `if [ -n "\${MURCOTT_WSL_CLI_DIR:-}" ]; then
  if [ -x "$MURCOTT_WSL_CLI_DIR/\${MURCOTT_CLI_COMMAND:-}" ]; then
    export PATH="$MURCOTT_WSL_CLI_DIR\${PATH:+:$PATH}"
  else
    printf 'Murcott CLI unavailable: cannot run %s. Check WSL Windows-drive mount options.\\n' "$MURCOTT_WSL_CLI_DIR/\${MURCOTT_CLI_COMMAND:-}" >&2
  fi
fi`
