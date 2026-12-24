import { BASH_CWD_REPORT_BLOCK } from '../../pty/shell-startup/shell-cwd-report'
/** Bash has one --rcfile wrapper, so login startup, OSC hooks and readiness share this file. */
import { BASH_PROMPT_COMMAND_COMPOSITION_BLOCK } from '../../pty/shell-startup/bash-prompt-command-composition'
import { MURCOTT_CLI_POSIX_PATH_RESTORE } from '../../../shared/shell/launch/murcott-cli-shell-path'
import { MANAGED_DATA_ACCOUNT_POSIX_RESTORE } from '../../../shared/shell/launch/agents/managed-data-account-shell'
import { WSL_MANAGED_CLI_PATH_RESTORE } from '../../wsl/execution/wsl-managed-cli-path-restore'
import { getPosixOmpShellWrapper } from '../../pty/shell-startup/omp-shell-wrapper'
import { getPosixCodexShellLaunchPreflight } from '../../../shared/shell/launch/agents/codex-shell-function'
import { getPosixClaudeShellFunction } from '../../../shared/shell/launch/agents/claude-shell-function'
import { getBashStartupCommandPromptBlock } from '../../pty/shell-startup/posix-shell-startup-command'
import {
  BASH_FEATURE_CHANNEL_BLOCK,
  SHELL_STARTUP_IDENTITY_MARKER_BLOCK
} from '../../pty/shell-startup/shell-templates'
import { SHELL_READY_MARKER_ESCAPED } from './local-pty-shell-ready-marker'
import { POSIX_WSL_SHELL_EXIT_FUNCTION } from '../../../shared/shell/wsl/wsl-shell-exit-marker'

export function getBashShellReadyRcfileContent(): string {
  return `# Murcott bash shell-ready wrapper
${BASH_FEATURE_CHANNEL_BLOCK}
${SHELL_STARTUP_IDENTITY_MARKER_BLOCK}
# Consume feature selection before startup files can inherit it into children.
__murcott_ready_marker=""
__murcott_has_feature ready && __murcott_ready_marker=1
unset _murcott_shell_features
unset -f __murcott_has_feature
# WSL: a startup file that execs another shell (often zsh or fish) never reaches this wrapper's prompt
# marker, so a held startup command would wait for the host's timeout. Mark readiness just before such
# an exec, as the guest login script does for a shell without a wrapper. Redirection-only execs keep bash.
# Always returns 0: under extdebug a nonzero DEBUG return skips the command. The trap's first word is
# the function, because profile tools that chain the previous DEBUG trap often keep only that word.
__murcott_exec_ready_guard() {
  # Hot path: runs for every startup-file command, so filter before any other work.
  case "$BASH_COMMAND" in exec[[:space:]]*|set[[:space:]]*|shopt[[:space:]]*|command[[:space:]]*|builtin[[:space:]]*) ;; *) return 0 ;; esac
  [[ -n "\${__murcott_ready_marker:-}" ]] || return 0
  (( BASH_SUBSHELL == 0 )) || return 0
  local __murcott_word __murcott_name="" __murcott_flags
  local -a __murcott_words
  # Splits on the user's IFS; an exotic one such as IFS=: can hide an exec, which then falls back to
  # the host's bounded timeout.
  read -ra __murcott_words <<<"$BASH_COMMAND"
  # command/builtin exec still replaces bash.
  while [[ "\${__murcott_words[0]:-}" == command || "\${__murcott_words[0]:-}" == builtin ]]; do
    __murcott_words=("\${__murcott_words[@]:1}")
  done
  case "\${__murcott_words[0]:-}" in
    exec)
      __murcott_word="\${__murcott_words[1]:-}"
      # Redirection-only execs keep bash: exec 3>f, exec 200>f, exec {fd}>f, exec >log.
      case "$__murcott_word" in ''|'<'*|'>'*|'&'*|'{'*) return 0 ;; esac
      local __murcott_digits="\${__murcott_word%%[!0-9]*}"
      if [[ -n "$__murcott_digits" ]]; then
        case "\${__murcott_word#"$__murcott_digits"}" in '<'*|'>'*) return 0 ;; esac
      fi
      __murcott_ready_marker=""
      printf "${SHELL_READY_MARKER_ESCAPED}"
      ;;
    set)
      # The user's own functrace must survive cleanup. Only option words before the first operand
      # or -- count, so set -- TERM is ignored while -eT and -o functrace are not.
      for __murcott_word in "\${__murcott_words[@]:1}"; do
        if [[ -n "$__murcott_name" ]]; then
          [[ "$__murcott_word" == functrace ]] && __murcott_exec_guard_functrace=\${__murcott_name#-}
          __murcott_name=""
          continue
        fi
        case "$__murcott_word" in
          --|-) break ;;
          -*|+*) ;;
          *) break ;;
        esac
        case "$__murcott_word" in
          -*T*) __murcott_exec_guard_functrace=1 ;;
          +*T*) __murcott_exec_guard_functrace="" ;;
        esac
        case "$__murcott_word" in
          -*o) __murcott_name=1 ;;
          +*o) __murcott_name=- ;;
        esac
      done
      ;;
    shopt)
      # shopt -so functrace / -uo functrace.
      __murcott_flags=""
      for __murcott_word in "\${__murcott_words[@]:1}"; do
        case "$__murcott_word" in
          -*) __murcott_flags="$__murcott_flags$__murcott_word" ;;
          functrace)
            case "$__murcott_flags" in
              *o*s*|*s*o*) __murcott_exec_guard_functrace=1 ;;
              *o*u*|*u*o*) __murcott_exec_guard_functrace="" ;;
            esac
            ;;
        esac
      done
      ;;
  esac
  return 0
}
# The guard costs a trap call per startup command, so arm it only when a startup file bash reads
# mentions exec (a builtin read, no fork). An exec only in a deeper file, such as one ~/.bashrc sources, is missed, and the host then
# releases the held command at its bounded timeout.
__murcott_startup_file_mentions_exec() {
  local __murcott_text=""
  [[ -r "$1" ]] || return 1
  IFS= read -r -d '' __murcott_text <"$1"
  [[ "$__murcott_text" == *exec[[:space:]]* ]]
}
__murcott_exec_guard_armed=""
if [[ -n "$__murcott_ready_marker" && -n "\${WSL_DISTRO_NAME:-}" ]]; then
  # /etc/profile sources /etc/profile.d/*.sh on most distros, and a login file often sources another
  # (.bash_profile sourcing .profile), so read all three. An unmatched glob stays literal and is skipped.
  for __murcott_login_file in /etc/profile "$HOME/.bash_profile" "$HOME/.bash_login" "$HOME/.profile" \\
    "$HOME/.bashrc" /etc/profile.d/*.sh; do
    __murcott_startup_file_mentions_exec "$__murcott_login_file" && __murcott_exec_guard_armed=1 && break
  done
  if [[ -n "$__murcott_exec_guard_armed" ]]; then
    __murcott_exec_guard_functrace=""
    [[ -o functrace ]] && __murcott_exec_guard_functrace=1
    # Commands in sourced startup files reach a DEBUG trap only under functrace.
    set -T
    # Pass $_ through: bash sets $_ to the trap command's last word, so profiles using . "$_" or cd "$_"
    # keep their value.
    trap '__murcott_exec_ready_guard "$_"' DEBUG
  fi
  unset __murcott_login_file
fi
unset -f __murcott_startup_file_mentions_exec
[[ -f /etc/profile ]] && source /etc/profile
if [[ -f "$HOME/.bash_profile" ]]; then
  source "$HOME/.bash_profile"
elif [[ -f "$HOME/.bash_login" ]]; then
  source "$HOME/.bash_login"
elif [[ -f "$HOME/.profile" ]]; then
  source "$HOME/.profile"
fi
# Drop the exec guard before the user's own DEBUG trap is adopted below; a trap the user set replaced it.
if [[ -n "$__murcott_exec_guard_armed" ]]; then
  # The literal is what trap -p prints for the guard, so arming it costs no command substitution.
  [[ "$(trap -p DEBUG)" == 'trap -- '\\''__murcott_exec_ready_guard "$_"'\\'' DEBUG' ]] && trap - DEBUG
  [[ -n "$__murcott_exec_guard_functrace" ]] || set +T
fi
# The guard stays defined: a profile tool may have chained the trap, and it is inert once marked.
unset __murcott_exec_guard_armed __murcott_exec_guard_functrace
# Older readline needs explicit bracketed paste so multiline prompts do not submit each newline.
[[ $- == *i* ]] && bind 'set enable-bracketed-paste on' 2>/dev/null
# Login profiles may already source .bashrc; sourcing it again would duplicate PATH, hooks and prompt setup.
__murcott_restore_agent_teams_path() {
  [[ -n "\${MURCOTT_AGENT_TEAMS_SHIM_DIR:-}" ]] || return 0
  case "$PATH" in
    "\${MURCOTT_AGENT_TEAMS_SHIM_DIR}"|"\${MURCOTT_AGENT_TEAMS_SHIM_DIR}:"*) return 0 ;;
  esac
  export PATH="\${MURCOTT_AGENT_TEAMS_SHIM_DIR}:$PATH"
}
__murcott_restore_agent_teams_path
${MURCOTT_CLI_POSIX_PATH_RESTORE}
${WSL_MANAGED_CLI_PATH_RESTORE}
# Restore Murcott-managed config after user startup files may override it.
[[ -n "\${MURCOTT_OPENCODE_CONFIG_DIR:-}" ]] && export OPENCODE_CONFIG_DIR="\${MURCOTT_OPENCODE_CONFIG_DIR}"
${MANAGED_DATA_ACCOUNT_POSIX_RESTORE}
[[ -n "\${MURCOTT_MIMOCODE_CONFIG_DIR:-}" ]] && export MIMOCODE_CONFIG_DIR="\${MURCOTT_MIMOCODE_CONFIG_DIR}"
${getPosixOmpShellWrapper()}
# Profile scripts must not replace Murcott's runtime CODEX_HOME.
[[ -n "\${MURCOTT_CODEX_HOME:-}" ]] && export CODEX_HOME="\${MURCOTT_CODEX_HOME}"
${getPosixCodexShellLaunchPreflight() + getPosixClaudeShellFunction()}
${BASH_CWD_REPORT_BLOCK}
# OSC 133 C/D clears agent status after interrupted CLIs exit without sending Stop/SessionEnd hooks.
__murcott_initializing_wrapper=1
__murcott_osc133_precmd() {
  local exit_code=$?
  __murcott_in_prompt_command=1
  __murcott_osc133_cwd_report
  # An interrupt skips the startup hook's own cleanup.
  unset __murcott_in_startup_command
  if [[ -n "\${__murcott_in_command:-}" ]]; then
    printf "\\033]133;D;%s\\007" "$exit_code"
    unset __murcott_in_command
  fi
  printf "\\033]133;A\\007"
  return "$exit_code"
}
__murcott_osc133_prompt_done() {
  # functrace runs DEBUG inside the adoption helpers; keep the prompt flag set so they cannot emit C.
  __murcott_adopt_outer_debug_trap
  unset __murcott_in_prompt_command
  trap '__murcott_osc133_preexec' DEBUG
}
__murcott_osc133_preexec() {
  if [[ -n "\${__murcott_prompt_status_capture_command:-}" && "$BASH_COMMAND" == "$__murcott_prompt_status_capture_command" ]]; then
    unset __murcott_initial_prompt
    __murcott_in_legacy_prompt_wrapper=1
    return 0
  fi
  if [[ -n "\${__murcott_initializing_wrapper:-}\${__murcott_in_debug_capture:-}\${__murcott_initial_prompt:-}\${__murcott_in_prompt_dispatch:-}\${__murcott_in_legacy_prompt_wrapper:-}\${__murcott_in_prompt_command:-}" ]]; then
    [[ -z "\${__murcott_initializing_wrapper:-}\${__murcott_in_debug_capture:-}" ]] || return 0
    if [[ -n "\${__murcott_initial_prompt:-}" && "$BASH_COMMAND" == "__murcott_osc133_precmd" ]]; then
      unset __murcott_initial_prompt; return 0
    fi
    if [[ -n "\${__murcott_in_prompt_dispatch:-}" ]]; then
      [[ -n "\${__murcott_dispatching_user_prompt_command:-}" ]] || return 0
      if [[ "\${FUNCNAME[1]:-}" == "__murcott_run_prompt_command_array" ]]; then
        case "$BASH_COMMAND" in
          '(( __murcott_exit_code == 0 ))'|'__murcott_restore_prompt_status "$__murcott_exit_code"'|'eval "$__murcott_prompt_part"'|'eval "$__murcott_final_prompt_command"'|__murcott_dispatching_user_prompt_command=*|__murcott_osc133_precmd|__murcott_osc133_prompt_done|__murcott_prompt_mark) return 0 ;;
        esac
      fi
    elif [[ "\${FUNCNAME[1]:-}" == "__murcott_run_prompt_command_array" || "$BASH_COMMAND" == "__murcott_run_prompt_command_array" ]]; then
      return 0
    fi
    [[ -z "\${__murcott_in_legacy_prompt_wrapper:-}" || -n "\${__murcott_dispatching_user_prompt_command:-}" ]] || return 0
    if [[ -n "\${__murcott_in_prompt_command:-}" && "$BASH_COMMAND" == "__murcott_in_debug_capture=1" ]]; then
      return 0
    fi
  fi
  case "\${FUNCNAME[1]:-}" in __murcott_osc133_*|__murcott_prompt_mark|__murcott_restore_prompt_status) return 0 ;; esac
  case "$BASH_COMMAND" in __murcott_osc133_precmd|__murcott_osc133_prompt_done|__murcott_prompt_mark) return 0 ;; esac
  __murcott_run_user_debug_trap
  [[ -z "\${__murcott_in_prompt_command:-}" ]] || return 0
  [[ -z "\${__murcott_in_command:-}" ]] || return 0
  # The startup hook publishes its own command start after echoing the submitted line.
  case "$BASH_COMMAND" in __murcott_run_startup_command|__murcott_in_startup_command=1) return 0 ;; esac
  [[ -z "\${__murcott_in_startup_command:-}" ]] || return 0
  # functrace subshells (e.g. PS0 $(...)) inherit this trap but cannot set __murcott_in_command here.
  (( BASH_SUBSHELL == 0 )) || return 0
  # DEBUG runs per simple command; chained traps may reenter for the same foreground command.
  printf "\\033]133;C\\007"
  __murcott_in_command=1
}
${BASH_PROMPT_COMMAND_COMPOSITION_BLOCK}
# Capture $? before the user's PROMPT_COMMAND chain mutates it.
__murcott_prepend_prompt_command "__murcott_osc133_precmd"
# Mark readiness after user prompt setup without rerunning startup files.
if [[ -n "$__murcott_ready_marker" ]]; then
  # Once: the host strips only the first marker, so later ones would reach the terminal.
  __murcott_prompt_mark() {
    [[ -n "\${__murcott_ready_marker:-}" ]] || return 0
    __murcott_ready_marker=""
    printf "${SHELL_READY_MARKER_ESCAPED}"
  }
  __murcott_append_prompt_command "__murcott_prompt_mark"
fi
__murcott_append_prompt_command '__murcott_in_debug_capture=1; __murcott_prompt_had_functrace=""; if [[ -o functrace ]]; then __murcott_prompt_had_functrace=1; set +T; fi; __murcott_outer_debug_trap_spec="$(trap -p DEBUG)"; [[ -z "$__murcott_prompt_had_functrace" ]] || set -T; unset __murcott_prompt_had_functrace __murcott_in_debug_capture'
__murcott_append_prompt_command "__murcott_osc133_prompt_done"
${getBashStartupCommandPromptBlock()}
# WSL: \`exit\` reports its status so the host can tell the shell's own exit from the distro
# stopping. Ctrl-D, signals and a terminate never run it. A user's own \`exit\` function or alias stays.
if [[ -n "\${WSL_DISTRO_NAME:-}" ]] && ! declare -F exit >/dev/null && ! alias exit >/dev/null 2>&1; then
${POSIX_WSL_SHELL_EXIT_FUNCTION}
  function exit { __murcott_wsl_exit "$@"; }
fi
__murcott_had_functrace=""
[[ -o functrace ]] && __murcott_had_functrace=1
set +T
__murcott_debug_trap_spec="$(trap -p DEBUG)"
[[ -z "$__murcott_had_functrace" ]] || set -T
if [[ -n "$__murcott_debug_trap_spec" && "$__murcott_debug_trap_spec" != "trap -- '__murcott_osc133_preexec' DEBUG" ]]; then
  __murcott_debug_trap_command="\${__murcott_debug_trap_spec#trap -- }"
  __murcott_debug_trap_command="\${__murcott_debug_trap_command% DEBUG}"
  eval "__murcott_user_debug_trap=$__murcott_debug_trap_command"
fi
unset __murcott_debug_trap_spec __murcott_debug_trap_command __murcott_had_functrace
unset -f __murcott_normalize_prompt_command_part __murcott_normalize_prompt_command __murcott_prepend_prompt_command __murcott_append_prompt_command
unset __murcott_prompt_command_normalized
# Arm DEBUG after wrapper setup to avoid fake foreground C/D events before the first prompt.
__murcott_initial_prompt=1
trap '__murcott_osc133_preexec' DEBUG
unset __murcott_initializing_wrapper
`
}
