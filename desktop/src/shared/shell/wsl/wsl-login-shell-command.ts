import { getFishClaudeShellFunction } from '../launch/agents/claude-shell-function'
import { getFishCodexShellLaunchPreflight } from '../launch/agents/codex-shell-function'
import { FISH_CWD_REPORT_BLOCK } from '../fish-cwd-report'
import { buildPosixStdoutFence, type PosixStdoutFence } from '../launch/posix-stdout-fence'
import { quotePosixShell } from '../launch/shell-argument-quoting'
import { wslShellExitMarkerPrintf } from './wsl-shell-exit-marker'

/** Use --exec to preserve guest argv. WSL’s -- expands $name even without a shell, corrupting scripts such as awk field references; host escaping cannot reliably prevent it. */
export function buildWslExecArgs(
  distro: string | undefined,
  shellArgs: readonly string[],
  options: { user?: string } = {}
): string[] {
  return [
    ...(distro ? ['-d', distro] : []),
    ...(options.user ? ['-u', options.user] : []),
    '--exec',
    ...shellArgs
  ]
}

export function buildWslLoginShellCommand(command: string): string {
  const quotedCommand = quotePosixShell(command)
  return [
    '_murcott_wsl_shell=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f7)',
    'if [ -z "$_murcott_wsl_shell" ] || [ ! -x "$_murcott_wsl_shell" ]; then',
    '  _murcott_wsl_shell="${SHELL:-/bin/bash}"',
    'fi',
    'if [ -z "$_murcott_wsl_shell" ] || [ ! -x "$_murcott_wsl_shell" ]; then',
    '  _murcott_wsl_shell=/bin/sh',
    'fi',
    '_murcott_wsl_shell_name=$(basename "$_murcott_wsl_shell" | tr "[:upper:]" "[:lower:]")',
    'case "$_murcott_wsl_shell_name" in',
    `  sh|dash) exec "$_murcott_wsl_shell" -lc ${quotedCommand} ;;`,
    `  bash|zsh|ksh|mksh|ash) exec "$_murcott_wsl_shell" -ilc ${quotedCommand} ;;`,
    `  *) exec /bin/sh -lc ${quotedCommand} ;;`,
    'esac'
  ].join('\n')
}

export type WslCapturedLoginShellCommand = PosixStdoutFence

/** Use interactive bash/zsh login rc files for the user’s PATH, then fence stdout to exclude distro rc/motd chatter. */
export function buildWslCapturedLoginShellCommand(
  command: string,
  nonce?: string
): WslCapturedLoginShellCommand {
  const fence = buildPosixStdoutFence(command, 'WSL', nonce)
  return { ...fence, command: buildWslLoginShellCommand(fence.command) }
}

/** A bridge fish pane's `-C`: run after the user's config.fish, so it adds and never replaces. */
export function getWslFishInitCommand(): string {
  return `${getFishCodexShellLaunchPreflight()}${getFishClaudeShellFunction()}\n${FISH_CWD_REPORT_BLOCK}\n${WSL_FISH_SHELL_EXIT_MARKER}`
}

// `exit` reports its status so the host can tell fish's own exit from the distro stopping, then
// exits with that same status. Ctrl-D, signals and a terminate never run it. A user's own `exit`
// function stays. No report from a command substitution, a signal or event handler, or an exit
// fish would refuse (jobs left, or more than one argument). A handler counts when any caller frame
// is a function `functions --handlers` lists: a user's HUP handler that exits is a hangup.
const WSL_FISH_SHELL_EXIT_MARKER = `if set -q fish_pid; and not functions -q exit
    function exit
        set -l __murcott_status $status
        if test (count $argv) -gt 1
            builtin exit $argv
            return
        end
        set -q argv[1]; and set __murcott_status $argv[1]
        set -l __murcott_handlers (functions --handlers 2>/dev/null | string replace -rf '^\\S+ (\\S+)$' '$1')
        set -l __murcott_in_handler
        for __murcott_frame in (status stack-trace | string replace -rf "^in function '([^']*)'.*" '$1')[2..-1]
            contains -- $__murcott_frame $__murcott_handlers; and set __murcott_in_handler 1
        end
        if not status is-command-substitution; and not jobs -q; and not set -q __murcott_in_handler[1]
            and string match -qr '^[0-9]+$' -- $__murcott_status
            ${wslShellExitMarkerPrintf('$__murcott_status')}
        end
        builtin exit $__murcott_status
    end
end`

// Mirrors the host scanner's OSC 777 ready marker; shared code cannot import the main-process constant.
const WSL_SHELL_READY_MARKER_PRINTF = 'printf "\\033]777;murcott-shell-ready\\007"'

/**
 * When the host asks for readiness (MURCOTT_SHELL_FEATURES has `ready`), the bash/zsh wrapper emits the
 * marker at its first prompt. A guest shell with no such wrapper (fish, sh, unknown shells, or a root
 * the guest cannot reach) gets the marker from this script instead, so a held startup command never
 * waits for the host's timeout: fish after its config via -C, the others right before exec.
 */
export function buildWslInteractiveLoginShellCommand(): string {
  return [
    '_murcott_wsl_shell=$(getent passwd "$(id -un)" 2>/dev/null | cut -d: -f7)',
    'if [ -z "$_murcott_wsl_shell" ] || [ ! -x "$_murcott_wsl_shell" ]; then',
    '  _murcott_wsl_shell="${SHELL:-/bin/bash}"',
    'fi',
    'if [ -z "$_murcott_wsl_shell" ] || [ ! -x "$_murcott_wsl_shell" ]; then',
    '  _murcott_wsl_shell=/bin/sh',
    'fi',
    '_murcott_shell_ready_root=""',
    // Use the host-published content-addressed wrapper root, /p-translated by WSLENV. Retain userData fallback for older hosts.
    'if [ -n "${MURCOTT_SHELL_READY_ROOT:-}" ]; then',
    '  _murcott_shell_ready_root="${MURCOTT_SHELL_READY_ROOT%/}"',
    'elif [ -n "${MURCOTT_USER_DATA_PATH:-}" ]; then',
    '  _murcott_shell_ready_root="${MURCOTT_USER_DATA_PATH%/}/shell-ready"',
    'fi',
    '_murcott_ready_pending=""',
    'case ",${MURCOTT_SHELL_FEATURES:-}," in',
    '  *,ready,*) _murcott_ready_pending=1 ;;',
    'esac',
    '_murcott_wsl_shell_name=$(basename "$_murcott_wsl_shell" | tr "[:upper:]" "[:lower:]")',
    'case "$_murcott_wsl_shell_name" in',
    '  bash)',
    '    if [ -n "${_murcott_shell_ready_root:-}" ] && [ -f "${_murcott_shell_ready_root}/bash/rcfile" ]; then',
    '      exec "$_murcott_wsl_shell" --rcfile "${_murcott_shell_ready_root}/bash/rcfile"',
    '    fi',
    '    ;;',
    // A WSL fish pane gets its agent wrappers and cwd hook here, without a shell-ready wrapper.
    // fish before 2.7 rejects -C and would fail the pane; it starts plain.
    // fish 2.x prints --version to stderr, so both streams are read.
    '  fish)',
    '    _murcott_fish_version=$("$_murcott_wsl_shell" --version 2>&1)',
    '    case "${_murcott_fish_version##*version }" in',
    '      [01].*|2.[0-6]|2.[0-6].*) ;;',
    '      *)',
    '        _murcott_fish_ready=""',
    '        if [ -n "$_murcott_ready_pending" ]; then',
    `          _murcott_fish_ready=${quotePosixShell(`\n${WSL_SHELL_READY_MARKER_PRINTF}\n`)}`,
    '          unset MURCOTT_SHELL_FEATURES',
    '        fi',
    `        exec "$_murcott_wsl_shell" -l -C ${quotePosixShell(getWslFishInitCommand())}"$_murcott_fish_ready"`,
    '        ;;',
    '    esac',
    '    ;;',
    '  zsh)',
    '    if [ -n "${_murcott_shell_ready_root:-}" ] && [ -d "${_murcott_shell_ready_root}/zsh" ]; then',
    '      export ZDOTDIR="${_murcott_shell_ready_root}/zsh"',
    '      _murcott_ready_pending=""',
    '    fi',
    '    ;;',
    // Why ENV: dash has no rcfile flag or prompt hook; an interactive sh reads $ENV after ~/.profile.
    // The shell expands ENV's value, so a root containing $, ` or \ is skipped, never mangled.
    '  sh|dash|ash)',
    '    if [ -n "${_murcott_shell_ready_root:-}" ] && [ -f "${_murcott_shell_ready_root}/sh/env" ]; then',
    '      case "$_murcott_shell_ready_root" in',
    "        *'$'*|*'`'*|*'\\'*) ;;",
    '        *)',
    // If ~/.profile replaces ENV, nothing of ours runs after it to unset this; it then holds only the
    // user's own former ENV value.
    '          if [ -n "${ENV+x}" ]; then export MURCOTT_WSL_USER_ENV="$ENV"; fi',
    '          export ENV="${_murcott_shell_ready_root}/sh/env"',
    '          ;;',
    '      esac',
    '    fi',
    '    ;;',
    'esac',
    'if [ -n "$_murcott_ready_pending" ]; then',
    '  unset MURCOTT_SHELL_FEATURES',
    `  ${WSL_SHELL_READY_MARKER_PRINTF}`,
    'fi',
    'exec "$_murcott_wsl_shell" -l'
  ].join('\n')
}
