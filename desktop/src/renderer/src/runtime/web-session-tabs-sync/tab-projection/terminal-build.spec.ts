import { afterEach, describe, expect, it } from 'vitest'
import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import {
  applyHostSleptTerminals,
  resetHostSleptTerminalsForTests
} from '@/components/terminal-pane/pty-transport/remote-runtime/attachment/host-slept-terminals'
import {
  indexMirroredTerminalSurfaces,
  resetMirroredTerminalHandlesForTests
} from '../terminal-handles/mirrored-terminal-handle-index'
import { buildMirroredTerminalTabs } from './terminal-build'

const pendingSurface = (parentTabId: string, leafId: string, agentSlept = false) => ({
  type: 'terminal',
  id: `${parentTabId}::${leafId}`,
  parentTabId,
  leafId,
  title: 'Terminal',
  isActive: true,
  status: 'pending-handle',
  terminal: null,
  ...(agentSlept
    ? {
        agentStatus: {
          state: 'done',
          prompt: '',
          updatedAt: 1,
          agentType: 'claude',
          paneSleep: { ptyId: 'host-pty' }
        }
      }
    : {})
})

const makeSnapshot = (tabs: ReturnType<typeof pendingSurface>[]): RuntimeMobileSessionTabsResult =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the terminal surface fields the build reads.
  ({ worktree: 'ws', tabs }) as unknown as RuntimeMobileSessionTabsResult

afterEach(() => {
  resetHostSleptTerminalsForTests()
  resetMirroredTerminalHandlesForTests()
})

describe('buildMirroredTerminalTabs', () => {
  it('reattaches the exact project shell when exit cleared the pane before the next snapshot', () => {
    const surface = {
      type: 'terminal' as const,
      id: 'tab::leaf',
      parentTabId: 'tab',
      leafId: 'leaf',
      title: 'Project',
      isActive: true,
      status: 'ready' as const
    }
    const before = makeSnapshot([])
    before.tabs = [{ ...surface, terminal: 'old', launchAgent: 'claude' }]
    const [original] = buildMirroredTerminalTabs(before, 'host', new Map(), {}, {}, 0, 0)
    const exited = { ...original.tab, ptyId: null }
    const after = makeSnapshot([])
    const shell = { ...surface, terminal: 'shell', projectShellFrom: 'old' }
    after.tabs = [shell]
    const previous = new Set<string>()
    const project = (tab = original.tab, replaced = previous) =>
      buildMirroredTerminalTabs(
        after,
        'host',
        new Map([[tab.id, tab]]),
        {},
        {},
        0,
        0,
        undefined,
        'remote',
        replaced
      )[0].tab
    expect(project(exited).generation).toBeUndefined()
    indexMirroredTerminalSurfaces('host', before)
    const other = new Set<string>()
    indexMirroredTerminalSurfaces('other', after, other)
    expect(project(exited, other).generation).toBeUndefined()
    indexMirroredTerminalSurfaces('host', after, previous)
    const fresh = project(exited)
    expect(fresh.generation).toBe(1)
    expect(fresh.ptyId).toBe(toRemoteRuntimePtyId('shell', 'host'))
    expect(project({ ...exited, ptyId: 'conflict' }).generation).toBeUndefined()
    expect(project({ ...exited, worktreeId: 'other' }).generation).toBeUndefined()
    expect(project(fresh).generation).toBe(1)
    const repeated = new Set<string>()
    indexMirroredTerminalSurfaces('host', after, repeated)
    expect(repeated.size).toBe(0)
    expect(project(exited, repeated).generation).toBeUndefined()
  })

  it('remounts once when a project shell replaces the exact retired Claude handle at the same leaf', () => {
    const surface = {
      type: 'terminal' as const,
      id: 'tab::leaf',
      parentTabId: 'tab',
      leafId: 'leaf',
      title: 'Project',
      isActive: true,
      status: 'ready' as const
    }
    const before = makeSnapshot([])
    before.tabs = [{ ...surface, terminal: 'term-before', launchAgent: 'claude' }]
    const [old] = buildMirroredTerminalTabs(before, 'env', new Map(), {}, {}, 0, 0)
    const after = makeSnapshot([])
    const shell = { ...surface, terminal: 'term-shell', projectShellFrom: 'term-before' }
    after.tabs = [shell]
    const next = (prev = old) =>
      buildMirroredTerminalTabs(
        after,
        'env',
        new Map([[prev.tab.id, prev.tab]]),
        { [prev.tab.id]: prev.layout },
        {},
        0,
        0
      )[0]
    after.tabs = [{ ...shell, projectShellFrom: 'another-terminal' }]
    expect(next().tab.generation).toBeUndefined()
    after.tabs = [shell]
    const fresh = next()
    expect(fresh.tab.generation).toBe(1)
    expect(fresh.tab.ptyId).toBe(toRemoteRuntimePtyId('term-shell', 'env'))
    expect(next(fresh).tab.generation).toBe(1)
  })

  it('drops host-slept agent and plain-shell panes from live activity while keeping briefly pending panes live', () => {
    const agentTab = toWebTerminalSurfaceTabId('agent')
    const shellTab = toWebTerminalSurfaceTabId('shell')
    const pendingTab = toWebTerminalSurfaceTabId('pending')
    const sleptShellPtyId = toRemoteRuntimePtyId('term-shell', 'env')
    const sleptAgentPtyId = toRemoteRuntimePtyId('term-agent', 'env')
    const pendingPtyId = toRemoteRuntimePtyId('term-pending', 'env')

    applyHostSleptTerminals('env', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'ws',
      generation: 1,
      phase: 'committed',
      ptyIds: ['pty-shell'],
      terminalHandles: ['term-shell']
    })

    const layout = (ptyId: string) => ({
      root: { type: 'leaf' as const, leafId: 'leaf' },
      activeLeafId: 'leaf',
      expandedLeafId: null,
      ptyIdsByLeafId: { leaf: ptyId }
    })

    const snapshot = makeSnapshot([
      pendingSurface('agent', 'leaf', true),
      pendingSurface('shell', 'leaf', false),
      pendingSurface('pending', 'leaf', false)
    ])

    const byId = new Map(
      buildMirroredTerminalTabs(
        snapshot,
        'env',
        new Map(),
        {
          [agentTab]: layout(sleptAgentPtyId),
          [shellTab]: layout(sleptShellPtyId),
          [pendingTab]: layout(pendingPtyId)
        },
        {
          [agentTab]: [sleptAgentPtyId],
          [shellTab]: [sleptShellPtyId],
          [pendingTab]: [pendingPtyId]
        },
        0,
        1
      ).map((entry) => [entry.tab.id, entry])
    )

    expect(byId.get(agentTab)?.ptyIds).toEqual([])
    expect(byId.get(agentTab)?.layout.ptyIdsByLeafId).toEqual({ leaf: sleptAgentPtyId })
    expect(byId.get(agentTab)?.tab.ptyId).toBe(sleptAgentPtyId)
    expect(byId.get(shellTab)?.ptyIds).toEqual([])
    expect(byId.get(shellTab)?.tab.ptyId).toBe(sleptShellPtyId)
    expect(byId.get(pendingTab)?.ptyIds).toEqual([pendingPtyId])

    // Once woken, a reused handle briefly going pending is no longer treated as slept.
    applyHostSleptTerminals('env', {
      type: 'worktreeTerminalSleepState',
      worktreeId: 'ws',
      generation: 1,
      phase: 'woken',
      ptyIds: ['pty-shell'],
      terminalHandles: ['term-shell']
    })
    const afterWake = new Map(
      buildMirroredTerminalTabs(
        makeSnapshot([pendingSurface('shell', 'leaf', false)]),
        'env',
        new Map(),
        { [shellTab]: layout(sleptShellPtyId) },
        { [shellTab]: [sleptShellPtyId] },
        0,
        2
      ).map((entry) => [entry.tab.id, entry])
    )
    expect(afterWake.get(shellTab)?.ptyIds).toEqual([sleptShellPtyId])
  })

  it('drops only the slept pane in a split tab while preserving non-slept siblings', () => {
    const splitTab = toWebTerminalSurfaceTabId('split')
    const ptyA = toRemoteRuntimePtyId('term-a', 'env')
    const ptyB = toRemoteRuntimePtyId('term-b', 'env')
    const snapshot = makeSnapshot([
      pendingSurface('split', 'a', true),
      pendingSurface('split', 'b', false)
    ])

    const [entry] = buildMirroredTerminalTabs(
      snapshot,
      'env',
      new Map(),
      {
        [splitTab]: {
          root: {
            type: 'split',
            direction: 'horizontal',
            ratio: 0.5,
            first: { type: 'leaf', leafId: 'a' },
            second: { type: 'leaf', leafId: 'b' }
          },
          activeLeafId: 'a',
          expandedLeafId: null,
          ptyIdsByLeafId: { a: ptyA, b: ptyB }
        }
      },
      { [splitTab]: [ptyA, ptyB] },
      0,
      1
    )

    expect(entry?.ptyIds).toEqual([ptyB])
  })
})
