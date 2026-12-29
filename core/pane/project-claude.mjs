import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { worktreeId } from './tabs.mjs'

const fields = new Set(['agent', 'worktree', 'clientOperationId', 'presentation', 'viewMode'])
const missing = () => new RpcError('invalid_worktree', 'Open an existing project folder first.')
const invalid = () => new RpcError('agent_session_operation_invalid', 'Open Claude again from the project menu.')

// The local + menu asks for a fresh terminal. The host alone supplies the CLI, directory,
// launch settings and hooks. A resume, a prompt or a trust decision needs a different route.
export function projectClaudeLauncher({ tabs, places, clock = Date.now }) {
  const opened = clock(), operations = new Map()
  async function create(key, cwd) {
    const dir = isAbsolute(cwd) && await stat(cwd).catch(() => null)
    if (!dir || !dir.isDirectory()) throw missing()
    const guard = () => {
      if (!places().some(p => p.id === key && p.root === cwd)) throw missing()
    }
    guard()
    const { tab } = await tabs.createTerminal({ worktree: key, agent: 'claude', select: false },
      { cwd, guard, projectClaude: { dev: dir.dev, ino: dir.ino } })
    return { paneKey: tab.parentTabId + ':' + tab.leafId, original: tab.terminal }
  }
  return async request => {
    if (request?.agent !== 'claude' || request.presentation !== 'background' || request.viewMode !== 'terminal' ||
        Object.keys(request).some(k => !fields.has(k)))
      throw new RpcError('unsupported_terminal_launch', 'Open a new Claude terminal without a prompt or launch options.')
    const key = worktreeId(request.worktree), cwd = places().find(p => p.id === key)?.root
    if (!cwd) throw missing()

    // The window retries a lost reply once with the same timestamp and nonce. Keep both
    // successes and failures through that window. Reject a request from before this host
    // started, since its terminal might still be alive in the backend.
    const id = request.clientOperationId, now = clock()
    if (typeof id !== 'string' || !/^\d{13}-[0-9a-f]{32}$/.test(id)) throw invalid()
    const at = Number(id.slice(0, 13)), oldest = Math.max(opened, now - 120_000)
    if (at < oldest || at > now) throw invalid()
    for (const [token, value] of operations) if (value.at < oldest) operations.delete(token)
    const previous = operations.get(id)
    if (previous && (previous.key !== key || previous.cwd !== cwd))
      throw new RpcError('agent_session_operation_conflict', 'This launch belongs to a different project.')
    if (!previous) {
      if (operations.size >= 1024) throw invalid()
      operations.set(id, { key, cwd, at, task: create(key, cwd) })
    }
    const { paneKey, original } = await operations.get(id).task
    const { terminal } = tabs.resolvePane({ worktreeId: key, paneKey })
    if (terminal?.handle !== original) throw new RpcError('no_connected_pty', 'The Claude terminal has closed.')
    return { terminal: { ...terminal, paneKey }, disposition: previous ? 'replayed' : 'created' }
  }
}
