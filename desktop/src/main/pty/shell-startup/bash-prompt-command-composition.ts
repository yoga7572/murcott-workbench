export const BASH_PROMPT_COMMAND_COMPOSITION_BLOCK = `# Finish bash-preexec's deferred install now; composing PROMPT_COMMAND would strand its install string.
# Not under function tracing: there Murcott's chained DEBUG trap fires preexec during prompt hooks, pairing the wrong command.
# Not for a multi-element PROMPT_COMMAND before bash 5.1: the install rewrites only element 0, so preexec reports the later elements.
if [[ -n "\${__bp_install_string:-}" && -z "\${__bp_enable_subshells:-}" && ! -o functrace && "\${PROMPT_COMMAND[*]:-}" == *"$__bp_install_string"* ]] &&
  ! shopt -q extdebug &&
  { [[ "\${!PROMPT_COMMAND[*]}" == 0 ]] || (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )); }; then
  # Its recursion guards skip the install's precmd run (the first prompt runs it) and keep this rcfile out of preexec.
  __bp_inside_precmd=1 __bp_inside_preexec=1
  eval "$__bp_install_string"
  __bp_preexec_interactive_mode=""
  __bp_inside_precmd=0 __bp_inside_preexec=0
fi
__murcott_normalize_prompt_command_part() {
  local __murcott_value="$1" __murcott_output_name="$2" __murcott_character __murcott_chunk
  local __murcott_value_length=\${#1} __murcott_suffix_length=0 __murcott_backslash_length=0
  local __murcott_output_length __murcott_scan_start
  while (( __murcott_value_length - __murcott_suffix_length >= 1024 )); do
    __murcott_scan_start=$(( __murcott_value_length - __murcott_suffix_length - 1024 ))
    __murcott_chunk="\${__murcott_value:__murcott_scan_start:1024}"
    case "$__murcott_chunk" in
      *[!$' \\t\\n;']*) break ;;
      *) __murcott_suffix_length=$(( __murcott_suffix_length + 1024 )) ;;
    esac
  done
  while (( __murcott_suffix_length < __murcott_value_length )); do
    __murcott_character="\${__murcott_value: -__murcott_suffix_length - 1:1}"
    case "$__murcott_character" in
      ' '|$'\\t'|$'\\n'|';') __murcott_suffix_length=$(( __murcott_suffix_length + 1 )) ;;
      *) break ;;
    esac
  done
  __murcott_output_length=$(( \${#__murcott_value} - __murcott_suffix_length ))
  while (( __murcott_output_length - __murcott_backslash_length >= 1024 )); do
    __murcott_scan_start=$(( __murcott_output_length - __murcott_backslash_length - 1024 ))
    __murcott_chunk="\${__murcott_value:__murcott_scan_start:1024}"
    case "$__murcott_chunk" in
      *[!\\\\]*) break ;;
      *) __murcott_backslash_length=$(( __murcott_backslash_length + 1024 )) ;;
    esac
  done
  while (( __murcott_backslash_length < __murcott_output_length )); do
    __murcott_character="\${__murcott_value:__murcott_output_length - __murcott_backslash_length - 1:1}"
    [[ "$__murcott_character" == '\\' ]] || break
    __murcott_backslash_length=$(( __murcott_backslash_length + 1 ))
  done
  # Preserve the first separator when an odd backslash run escapes it.
  if (( __murcott_suffix_length > 0 && __murcott_backslash_length % 2 == 1 )); then
    __murcott_suffix_length=$(( __murcott_suffix_length - 1 ))
    __murcott_backslash_length=0
  fi
  __murcott_output_length=$(( \${#__murcott_value} - __murcott_suffix_length ))
  __murcott_value="\${__murcott_value:0:__murcott_output_length}"
  # Bash 4.4-5.0 scalar prompt evaluation preserves an odd terminal backslash.
  if (( __murcott_suffix_length == 0 && ((BASH_VERSINFO[0] == 4 && BASH_VERSINFO[1] >= 4) || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] == 0)) && __murcott_backslash_length % 2 == 1 )); then
    __murcott_value="$__murcott_value\\\\"
  fi
  printf -v "$__murcott_output_name" '%s' "$__murcott_value"
}
__murcott_restore_prompt_status() {
  return "$1"
}
__murcott_update_user_debug_trap() {
  local __murcott_debug_trap_spec="$1" __murcott_unchanged_debug_trap_spec="$2"
  local __murcott_debug_trap_command
  [[ "$__murcott_debug_trap_spec" != "$__murcott_unchanged_debug_trap_spec" ]] || return 0
  [[ "$__murcott_debug_trap_spec" != "trap -- '__murcott_osc133_preexec' DEBUG" ]] || return 0
  if [[ -z "$__murcott_debug_trap_spec" ]]; then
    __murcott_user_debug_trap=""
    unset __murcott_chained_debug_trap
    return 0
  fi
  __murcott_debug_trap_command="\${__murcott_debug_trap_spec#trap -- }"
  __murcott_debug_trap_command="\${__murcott_debug_trap_command% DEBUG}"
  eval "__murcott_user_debug_trap=$__murcott_debug_trap_command"
  unset __murcott_chained_debug_trap
}
__murcott_run_user_debug_trap() {
  if [[ -n "\${__murcott_user_debug_trap:-}" ]]; then
    eval "$__murcott_user_debug_trap" || true
  fi
}
__murcott_adopt_outer_debug_trap() {
  local __murcott_debug_trap_spec="\${__murcott_outer_debug_trap_spec:-}"
  unset __murcott_outer_debug_trap_spec
  __murcott_update_user_debug_trap "$__murcott_debug_trap_spec" "trap -- '__murcott_osc133_preexec' DEBUG"
}
__murcott_run_prompt_command_array() {
  local __murcott_exit_code="\${__murcott_prompt_status:-$?}" __murcott_prompt_part __murcott_prompt_index __murcott_user_count
  local __murcott_suffix_part
  local __murcott_final_prompt_command
  local __murcott_in_prompt_dispatch=1 __murcott_dispatching_user_prompt_command=""
  unset __murcott_prompt_status
  __murcott_adopt_outer_debug_trap
  trap '__murcott_osc133_preexec' DEBUG
  for __murcott_prompt_part in "\${__murcott_prompt_command_prefix[@]+"\${__murcott_prompt_command_prefix[@]}"}"; do
    if (( __murcott_exit_code == 0 )); then
      eval "$__murcott_prompt_part"
    else
      __murcott_restore_prompt_status "$__murcott_exit_code" || eval "$__murcott_prompt_part"
    fi
  done
  __murcott_user_count=0
  for __murcott_prompt_part in "\${__murcott_prompt_command_array[@]+"\${__murcott_prompt_command_array[@]}"}"; do
    __murcott_user_count=$(( __murcott_user_count + 1 ))
  done
  for (( __murcott_prompt_index = 0; __murcott_prompt_index + 1 < __murcott_user_count; __murcott_prompt_index++ )); do
    __murcott_prompt_part="\${__murcott_prompt_command_array[__murcott_prompt_index]}"
    __murcott_dispatching_user_prompt_command=1
    if (( __murcott_exit_code == 0 )); then
      eval "$__murcott_prompt_part"
    else
      __murcott_restore_prompt_status "$__murcott_exit_code" || eval "$__murcott_prompt_part"
    fi
    __murcott_dispatching_user_prompt_command=""
  done
  if (( __murcott_user_count > 0 )); then
    __murcott_prompt_part="\${__murcott_prompt_command_array[__murcott_user_count - 1]}"
    # Why: keep the final user hook and Murcott suffixes in one status-preserving eval.
    __murcott_final_prompt_command='eval "$__murcott_prompt_part"'
    for __murcott_suffix_part in "\${__murcott_prompt_command_suffix[@]+"\${__murcott_prompt_command_suffix[@]}"}"; do
      __murcott_final_prompt_command+=$'\\n'"$__murcott_suffix_part"
    done
    __murcott_dispatching_user_prompt_command=1
    if (( __murcott_exit_code == 0 )); then
      eval "$__murcott_final_prompt_command"
    else
      __murcott_restore_prompt_status "$__murcott_exit_code" || eval "$__murcott_final_prompt_command"
    fi
    __murcott_dispatching_user_prompt_command=""
  else
    for __murcott_prompt_part in "\${__murcott_prompt_command_suffix[@]+"\${__murcott_prompt_command_suffix[@]}"}"; do
      if (( __murcott_exit_code == 0 )); then
        eval "$__murcott_prompt_part"
      else
        __murcott_restore_prompt_status "$__murcott_exit_code" || eval "$__murcott_prompt_part"
      fi
    done
  fi
  return "$__murcott_exit_code"
}
__murcott_finish_legacy_prompt_dispatch() {
  local __murcott_suffix_part
  if [[ -n "\${__murcott_in_prompt_command:-}" ]]; then
    for __murcott_suffix_part in "\${__murcott_prompt_command_suffix[@]+"\${__murcott_prompt_command_suffix[@]}"}"; do
      eval "$__murcott_suffix_part"
    done
  fi
}
__murcott_normalize_prompt_command() {
  [[ -z "\${__murcott_prompt_command_normalized:-}" ]] || return 0
  local __murcott_prompt_part
  local -a __murcott_normalized=()
  for __murcott_prompt_part in "\${PROMPT_COMMAND[@]+"\${PROMPT_COMMAND[@]}"}"; do
    __murcott_normalize_prompt_command_part "$__murcott_prompt_part" __murcott_prompt_part
    [[ -n "$__murcott_prompt_part" ]] && __murcott_normalized+=("$__murcott_prompt_part")
  done
  __murcott_prompt_command_normalized=1
  if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )); then
    PROMPT_COMMAND=("\${__murcott_normalized[@]+"\${__murcott_normalized[@]}"}")
  else
    __murcott_prompt_command_array=("\${__murcott_normalized[@]+"\${__murcott_normalized[@]}"}")
    __murcott_prompt_command_prefix=()
    __murcott_prompt_command_suffix=()
    unset PROMPT_COMMAND
    # Why: PID scope distinguishes legacy prompt dispatch from ordinary user command text.
    __murcott_prompt_status_variable="__murcott_prompt_status_$$"
    __murcott_prompt_status_capture_command="$__murcott_prompt_status_variable=\\$?"
    __murcott_prompt_status_value="\\\${$__murcott_prompt_status_variable}"
    # Why: a changed DEBUG trap misses the capture command, and bash <= 4.3 reverts traps set in functions.
    PROMPT_COMMAND="$__murcott_prompt_status_capture_command; __murcott_in_legacy_prompt_wrapper=1; __murcott_prompt_status=$__murcott_prompt_status_value"'; __murcott_prompt_had_functrace=""; if [[ -o functrace ]]; then __murcott_prompt_had_functrace=1; set +T; fi; __murcott_outer_debug_trap_spec="$(trap -p DEBUG)"; [[ -z "$__murcott_prompt_had_functrace" ]] || set -T; unset __murcott_prompt_had_functrace; __murcott_run_prompt_command_array; __murcott_finish_legacy_prompt_dispatch; trap __murcott_osc133_preexec DEBUG; unset __murcott_in_legacy_prompt_wrapper'
  fi
}
__murcott_prepend_prompt_command() {
  local command="$1"
  __murcott_normalize_prompt_command
  if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )); then
    PROMPT_COMMAND=("$command" "\${PROMPT_COMMAND[@]+"\${PROMPT_COMMAND[@]}"}")
  else
    __murcott_prompt_command_prefix=("$command" "\${__murcott_prompt_command_prefix[@]+"\${__murcott_prompt_command_prefix[@]}"}")
  fi
}
__murcott_append_prompt_command() {
  local command="$1"
  __murcott_normalize_prompt_command
  if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )); then
    PROMPT_COMMAND+=("$command")
  else
    __murcott_prompt_command_suffix+=("$command")
  fi
}`
