import { describe, expect, it } from 'vitest'
import {
  RUNTIME_SOURCE_ID_ENV,
  RUNTIME_SOURCE_INCARNATION_ENV,
  RUNTIME_SOURCE_PROFILE_PATH_ENV
} from '../../shared/remote-runtime/host-catalog/runtime-source-env'
import { RuntimeClientError } from '../runtime/connection/types'
import {
  findCallerInRemovalTarget,
  type CallerTerminalLookupClient
} from './worktree-removal-caller-in-target'

const target = { id: 'repo-1::/work/probe', path: '/work/probe', hostId: 'local' as const }

const terminals: Record<string, { worktreeId: string; executionHostId: 'local' | 'ssh:box' }> = {
  term_self: { worktreeId: 'repo-1::/work/probe', executionHostId: 'local' },
  term_win: { worktreeId: 'repo-1::c:/work/probe', executionHostId: 'local' },
  term_folder: { worktreeId: 'folder:f1', executionHostId: 'local' },
  term_twin: { worktreeId: 'repo-1::/work/probe', executionHostId: 'ssh:box' }
}

const panes: Record<
  string,
  { handle: string; worktreeId: string; executionHostId: 'local' | 'ssh:box'; connected: boolean }
> = {
  'tab-1:leaf-1': {
    handle: 'term_reminted',
    worktreeId: 'repo-1::/work/probe',
    executionHostId: 'local',
    connected: true
  },
  'tab-dead:leaf-dead': {
    handle: 'term_dead',
    worktreeId: 'repo-1::/work/probe',
    executionHostId: 'local',
    connected: false
  }
}

const chats: Record<string, string> = {
  'murcott_session_id:sess-self': 'repo-1::/work/probe',
  'murcott_session_id:sess-folder': 'folder:f1'
}

const lookupFailures: Record<string, string> = {
  structworker_1: 'terminal_unsupported_for_agent_session',
  term_unreachable: 'runtime_unavailable'
}

function makeHost(
  overrides: { isRemote?: boolean; userDataPath?: string } = {}
): CallerTerminalLookupClient {
  async function call(
    method: 'terminal.show',
    params: { terminal: string }
  ): Promise<{ result: { terminal: { worktreeId: string; executionHostId: 'local' | 'ssh:box' } } }>
  async function call(
    method: 'terminal.resolvePane',
    params: { paneKey: string }
  ): Promise<{
    result: {
      terminal: {
        handle: string
        worktreeId: string
        executionHostId: 'local' | 'ssh:box'
        connected: boolean
      }
    }
  }>
  async function call(
    method: 'orchestration.partyLocation',
    params: { address: string }
  ): Promise<{
    result: { location: { kind: 'chat'; sessionId: string; worktreeId: string } | null }
  }>
  async function call(
    method: 'terminal.show' | 'terminal.resolvePane' | 'orchestration.partyLocation',
    params: { terminal?: string; paneKey?: string; address?: string }
  ): Promise<{ result: unknown }> {
    if (method === 'terminal.show') {
      const handle = params.terminal ?? ''
      const terminal = terminals[handle]
      if (!terminal) {
        const code = lookupFailures[handle] ?? 'terminal_handle_stale'
        throw new RuntimeClientError(code, code)
      }
      return { result: { terminal } }
    }
    if (method === 'terminal.resolvePane') {
      const paneKey = params.paneKey ?? ''
      const terminal = panes[paneKey]
      if (!terminal) {
        const code = paneKey === 'pane-unreachable' ? 'runtime_unavailable' : 'terminal_not_found'
        throw new RuntimeClientError(code, code)
      }
      return { result: { terminal } }
    }
    const address = params.address ?? ''
    if (address === 'murcott_session_id:sess-unreachable') {
      throw new RuntimeClientError('runtime_unavailable', 'runtime_unavailable')
    }
    const worktreeId = chats[address]
    return {
      result: {
        location: worktreeId ? { kind: 'chat', sessionId: address, worktreeId } : null
      }
    }
  }
  return {
    isRemote: overrides.isRemote ?? false,
    userDataPath: overrides.userDataPath ?? '/profile/current',
    call
  }
}

describe('findCallerInRemovalTarget', () => {
  const host = makeHost()
  const find = findCallerInRemovalTarget

  it('names the calling terminal when it belongs to the target worktree or folder workspace', async () => {
    await expect(find(host, target, { MURCOTT_TERMINAL_HANDLE: 'term_self' })).resolves.toEqual({
      kind: 'terminal',
      handle: 'term_self'
    })
    await expect(
      find(
        host,
        { id: 'repo-1::C:\\work\\probe', path: 'C:\\work\\probe', hostId: 'local' },
        { MURCOTT_TERMINAL_HANDLE: 'term_win' }
      )
    ).resolves.toEqual({ kind: 'terminal', handle: 'term_win' })
    await expect(
      find(host, { id: 'folder:f1' }, { MURCOTT_TERMINAL_HANDLE: 'term_folder' })
    ).resolves.toEqual({ kind: 'terminal', handle: 'term_folder' })
  })

  it('recovers via MURCOTT_PANE_KEY when MURCOTT_TERMINAL_HANDLE is stale after a restart', async () => {
    await expect(
      find(host, target, {
        MURCOTT_TERMINAL_HANDLE: 'term_stale_after_restart',
        MURCOTT_PANE_KEY: 'tab-1:leaf-1'
      })
    ).resolves.toEqual({ kind: 'terminal', handle: 'term_reminted' })
    await expect(
      find(host, target, { MURCOTT_PANE_KEY: 'tab-dead:leaf-dead' })
    ).resolves.toBeUndefined()
  })

  it("recovers via the MURCOTT_AGENT_PANE alias over a Hermes gateway's stale MURCOTT_PANE_KEY", async () => {
    await expect(
      find(host, target, {
        MURCOTT_TERMINAL_HANDLE: 'term_stale_after_restart',
        MURCOTT_PANE_KEY: 'tab-gateway:leaf-gateway',
        MURCOTT_AGENT_PANE: 'tab-1:leaf-1'
      })
    ).resolves.toEqual({ kind: 'terminal', handle: 'term_reminted' })
  })

  it('names a structured chat session that belongs to the target workspace on the same host', async () => {
    const self = { kind: 'session', address: 'murcott_session_id:sess-self' }
    await expect(
      find(host, target, {
        MURCOTT_TERMINAL_HANDLE: 'structworker_1',
        MURCOTT_AGENT_SESSION_ID: 'sess-self'
      })
    ).resolves.toEqual(self)
    await expect(
      find(host, { id: 'folder:f1' }, { MURCOTT_AGENT_SESSION_ID: 'sess-folder' })
    ).resolves.toEqual({ kind: 'session', address: 'murcott_session_id:sess-folder' })
    await expect(
      find(
        host,
        { id: 'repo-1::/work/probe', hostId: 'ssh:box' },
        { MURCOTT_AGENT_SESSION_ID: 'sess-self' }
      )
    ).resolves.toBeUndefined()
  })

  it('finds no caller for another host, another Murcott profile, remote targets, or no caller env', async () => {
    await expect(
      find(host, target, { MURCOTT_TERMINAL_HANDLE: 'term_twin' })
    ).resolves.toBeUndefined()
    await expect(find(host, target, {})).resolves.toBeUndefined()
    await expect(
      find(makeHost({ isRemote: true }), target, { MURCOTT_TERMINAL_HANDLE: 'term_self' })
    ).resolves.toBeUndefined()
    await expect(
      find(host, target, {
        MURCOTT_PANE_KEY: 'tab-1:leaf-1',
        MURCOTT_AGENT_SESSION_ID: 'sess-self',
        [RUNTIME_SOURCE_ID_ENV]: 'other-install',
        [RUNTIME_SOURCE_INCARNATION_ENV]: 'inc-1',
        [RUNTIME_SOURCE_PROFILE_PATH_ENV]: '/profile/other'
      })
    ).resolves.toBeUndefined()
  })

  it('skips only missing-terminal/session errors and surfaces runtime_unavailable', async () => {
    await expect(
      find(host, target, { MURCOTT_TERMINAL_HANDLE: 'structworker_1' })
    ).resolves.toBeUndefined()
    for (const env of [
      { MURCOTT_TERMINAL_HANDLE: 'term_unreachable' },
      { MURCOTT_PANE_KEY: 'pane-unreachable' },
      { MURCOTT_AGENT_SESSION_ID: 'sess-unreachable' }
    ]) {
      await expect(find(host, target, env)).rejects.toMatchObject({ code: 'runtime_unavailable' })
    }
  })
})
