import type { PreloadApi } from '../../../../../preload/api-types'
import type { RuntimeTerminalListResult } from '../../../../../shared/terminal/runtime/runtime-terminal-contracts'
import {
  parseRemoteRuntimePtyId,
  toRemoteRuntimePtyId
} from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { RuntimeRpcCallError } from '../../../runtime/rpc/calls/runtime-rpc-result'
import { callRuntimeResult } from '../../runtime/client/web-runtime-calls'
import { requireActiveEnvironmentOrNull } from '../../runtime/client/web-runtime-session'

type HostTerminal = RuntimeTerminalListResult['terminals'][number] & {
  cwd?: string
  agent?: string | null
}
type PtyApi = NonNullable<Partial<PreloadApi>['pty']>

/** Every terminal the host runs, also those no tab leads to: this is where the person ends them. */
async function hostTerminals(): Promise<HostTerminal[]> {
  if (!requireActiveEnvironmentOrNull()) {
    return []
  }
  const { terminals } = await callRuntimeResult<{ terminals: HostTerminal[] }>('terminal.list', {
    strays: true,
    includePreview: false
  })
  return terminals.filter((terminal) => terminal.connected)
}

const isGone = (error: unknown): boolean =>
  error instanceof RuntimeRpcCallError && error.code === 'terminal_handle_stale'

/** True once the terminal is over, whoever ended it. */
async function endHostTerminal(handle: string): Promise<void> {
  try {
    await callRuntimeResult('terminal.close', { terminal: handle })
  } catch (error) {
    if (!isGone(error)) {
      throw error
    }
  }
}

export const listHostTerminalSessions: PtyApi['listSessions'] = async (_scope, admission) => {
  // Only for the list the person looks at. Workspace activation reads this as "terminals of this
  // window to adopt", and the host's are not: its tabs already show them.
  if (!admission?.resourceManagerView) {
    return []
  }
  const environmentId = requireActiveEnvironmentOrNull()?.id
  return (await hostTerminals()).map((terminal) => ({
    id: toRemoteRuntimePtyId(terminal.handle, environmentId),
    ...(terminal.incarnationId ? { incarnationId: terminal.incarnationId } : {}),
    cwd: terminal.cwd ?? terminal.worktreePath,
    title: terminal.title ?? '',
    worktreeId: terminal.worktreeId,
    ...(terminal.tabId && terminal.leafId
      ? { paneKey: `${terminal.tabId}:${terminal.leafId}` }
      : {}),
    agentOwnership: terminal.agent ? 'present' : terminal.orphaned ? 'unknown' : 'absent'
  }))
}

export const killHostTerminal: PtyApi['kill'] = async (ptyId, options) => {
  const remote = parseRemoteRuntimePtyId(ptyId)
  // `replaced` and `keepHistory` are this window letting go of its own pane, not an end to the program.
  if (!remote || options?.replaced || options?.keepHistory) {
    return
  }
  await endHostTerminal(remote.handle)
}

export const hostTerminalManagement: Pick<
  PtyApi['management'],
  'listSessions' | 'killOne' | 'killAll'
> = {
  listSessions: async () => ({
    sessions: (await hostTerminals()).map((terminal) => ({
      sessionId: terminal.handle,
      state: 'running' as const,
      shellState: 'ready' as const,
      isAlive: true,
      pid: null,
      cwd: terminal.cwd ?? null,
      cols: 0,
      rows: 0,
      createdAt: 0,
      protocolVersion: 0
    })),
    degraded: false
  }),
  killOne: async ({ sessionId }) => {
    await endHostTerminal(sessionId)
    return { success: true }
  },
  killAll: async () => {
    const all = await hostTerminals()
    const ended = await Promise.allSettled(all.map(({ handle }) => endHostTerminal(handle)))
    const killedSessionIds = all
      .filter((_, index) => ended[index]?.status === 'fulfilled')
      .map(({ handle }) => handle)
    return {
      killedCount: killedSessionIds.length,
      remainingCount: all.length - killedSessionIds.length,
      killedSessionIds
    }
  }
}
