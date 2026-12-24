// Login profiles can rebuild PATH; re-add Murcott's CLI first and Murcott's own agent copies last.
export const MURCOTT_CLI_POSIX_PATH_RESTORE = `if [ -n "\${MURCOTT_CLI_BIN_DIR:-}" ]; then
  case "\${PATH:-}" in
    "$MURCOTT_CLI_BIN_DIR"|"$MURCOTT_CLI_BIN_DIR":*) ;;
    *) export PATH="$MURCOTT_CLI_BIN_DIR\${PATH:+:$PATH}" ;;
  esac
fi
if [ -n "\${MURCOTT_MANAGED_AGENT_PATH:-}" ]; then
  case ":\${PATH:-}:" in
    *":$MURCOTT_MANAGED_AGENT_PATH:"*) ;;
    *) export PATH="\${PATH:+$PATH:}$MURCOTT_MANAGED_AGENT_PATH" ;;
  esac
fi`

// Fish equivalent of MURCOTT_CLI_POSIX_PATH_RESTORE; never uses bare fish_add_path (which mutates universal $fish_user_paths).
export const MURCOTT_CLI_FISH_PATH_RESTORE = `if set -q MURCOTT_CLI_BIN_DIR; and test -n "$MURCOTT_CLI_BIN_DIR"
  if not set -q PATH[1]; or test "x$PATH[1]" != "x$MURCOTT_CLI_BIN_DIR"
    set -l _murcott_path_rest
    for _murcott_path_entry in $PATH
      if test "x$_murcott_path_entry" != "x$MURCOTT_CLI_BIN_DIR"
        set -a _murcott_path_rest "$_murcott_path_entry"
      end
    end
    set -gx PATH "$MURCOTT_CLI_BIN_DIR" $_murcott_path_rest
  end
end
if set -q MURCOTT_MANAGED_AGENT_PATH
  for _murcott_agent_dir in $MURCOTT_MANAGED_AGENT_PATH
    if test -n "$_murcott_agent_dir"; and not contains -- "$_murcott_agent_dir" $PATH
      set -gx PATH $PATH "$_murcott_agent_dir"
    end
  end
end`
