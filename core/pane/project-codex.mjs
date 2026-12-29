import { access, stat } from 'node:fs/promises'
import { constants } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { worktreeId } from './tabs.mjs'

export const projectCodexCapability = 'session-tabs.project-codex-terminal.v1'
const fields = new Set(['worktree', 'projectTerminal', 'targetGroupId', 'select', 'activate', 'navigation'])

// The user's interactive login shell resolves the name, including aliases and functions.
// Startup files can change directory. The registered directory is a positional argument,
// never part of the shell program. Neither a command nor text is sent to a running terminal.
const line = [
  'if ! builtin cd -- "$1"; then',
  '  printf "\\nMurcott: could not enter the project folder.\\n"',
  'elif ! command -v codex >/dev/null 2>&1; then',
  '  printf "\\nMurcott: codex was not found in your login shell.\\n"',
  'else',
  '  set --',
  '  codex "$@" && exit 0',
  '  printf "\\nMurcott: Codex exited with status %s.\\n" "$?"',
  'fi',
  'printf "Press Return to close this terminal.\\n"',
  'IFS= read -r _murcott_close',
  'exit 1'
].join('\n')

export function projectCodexLauncher({ env, places, tabs }) {
  const shell = env.SHELL || '/bin/zsh'
  if (!isAbsolute(shell) || !['zsh','bash'].includes(basename(shell))) return null
  return async params => {
    if (params.projectTerminal !== 'codex' || Object.keys(params).some(k => !fields.has(k)) ||
        params.select === false || (params.targetGroupId != null && typeof params.targetGroupId !== 'string'))
      throw new RpcError('unsupported_terminal_launch', 'Open a new Codex terminal without a prompt or launch options.')
    const key = worktreeId(params.worktree)
    const registered = () => places().find(place => place.id === key)?.root
    const cwd = registered()
    if (!cwd || !isAbsolute(cwd) || !(await stat(cwd).catch(() => null))?.isDirectory())
      throw new RpcError('invalid_worktree', 'Open an existing project folder first.')
    try { await access(shell, constants.X_OK) }
    catch { throw new RpcError('shell_not_found', 'Your login shell could not be started.') }
    if (registered() !== cwd) throw new RpcError('invalid_worktree', 'The project changed. Open it again.')
    return tabs.createTerminal({ worktree: key, targetGroupId: params.targetGroupId, title: 'Codex', select: true },
      { cwd, run: { argv: [shell, '-ilc', line, 'codex', cwd] } })
  }
}
