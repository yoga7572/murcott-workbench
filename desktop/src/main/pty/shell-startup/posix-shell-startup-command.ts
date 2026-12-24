import { basename, win32 as pathWin32 } from 'node:path'

export const POSIX_SHELL_STARTUP_COMMAND_ENV = 'MURCOTT_POSIX_SHELL_STARTUP_COMMAND'

export function supportsPosixShellStartupCommand(shellPath: string): boolean {
  const shellName = pathWin32.basename(basename(shellPath)).toLowerCase()
  return shellName === 'bash' || shellName === 'zsh' || shellName === 'fish'
}

export function getBashStartupCommandPromptBlock(): string {
  return `if [[ \${${POSIX_SHELL_STARTUP_COMMAND_ENV}+present} == present ]]; then
  __murcott_remove_startup_command_prompt_hook() {
    local __murcott_item
    local -a __murcott_remaining=()
    if (( BASH_VERSINFO[0] > 5 || (BASH_VERSINFO[0] == 5 && BASH_VERSINFO[1] >= 1) )); then
      for __murcott_item in "\${PROMPT_COMMAND[@]+"\${PROMPT_COMMAND[@]}"}"; do
        [[ "$__murcott_item" == "__murcott_run_startup_command" ]] || __murcott_remaining+=("$__murcott_item")
      done
      PROMPT_COMMAND=("\${__murcott_remaining[@]+"\${__murcott_remaining[@]}"}")
    else
      for __murcott_item in "\${__murcott_prompt_command_suffix[@]+"\${__murcott_prompt_command_suffix[@]}"}"; do
        [[ "$__murcott_item" == "__murcott_run_startup_command" ]] || __murcott_remaining+=("$__murcott_item")
      done
      __murcott_prompt_command_suffix=("\${__murcott_remaining[@]+"\${__murcott_remaining[@]}"}")
    fi
  }
  __murcott_run_startup_command() {
    __murcott_in_startup_command=1
    local __murcott_command="$${POSIX_SHELL_STARTUP_COMMAND_ENV}" __murcott_status
    unset ${POSIX_SHELL_STARTUP_COMMAND_ENV}
    __murcott_remove_startup_command_prompt_hook
    unset -f __murcott_remove_startup_command_prompt_hook
    builtin history -s "$__murcott_command" 2>/dev/null || true
    builtin printf '%s\n' "$__murcott_command"
    __murcott_in_command=1
    builtin printf "\\033]133;C\\007"
    eval "$__murcott_command"
    __murcott_status=$?
    builtin printf "\\033]133;D;%s\\007" "$__murcott_status"
    unset -f __murcott_run_startup_command
    # Why last: functrace runs DEBUG before every statement here, and only the flag keeps it from emitting C.
    unset __murcott_in_command __murcott_in_startup_command
  }
  __murcott_append_prompt_command "__murcott_run_startup_command"
fi`
}
