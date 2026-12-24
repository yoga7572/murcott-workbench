import { expect, it, vi } from 'vitest'
import { registerLazyPluginHandlers } from '../../ipc/plugins/lazy-plugins-ipc'
import type { Store } from '../../persistence/loading-store/store'
import type { PluginService } from '../plugin-service'

const handlers = vi.hoisted(() => new Map<string, (event: unknown, raw: unknown) => unknown>())
vi.mock('electron', () => ({
  app: {},
  ipcMain: {
    handle: (channel: string, listener: (event: unknown, raw: unknown) => unknown) => {
      handlers.set(channel, listener)
    }
  }
}))

it('does not start a plugin service for unheard notes, and validates before publishing', () => {
  const emitEvent = vi.fn()
  const wantsEvent = vi.fn(() => false)
  const ensurePluginsInitialized = vi.fn()
  let service: PluginService | null = null
  const store = { getWorktreeMeta: () => undefined } as unknown as Store
  registerLazyPluginHandlers({ store, getPluginService: () => service, ensurePluginsInitialized })
  const report = handlers.get('plugins:reviewNotesSent')
  expect(report).toBeTypeOf('function')
  if (!report) {
    throw new Error('The native review note delivery notification has no receiver')
  }
  const evidence = {
    workspaceId: 'folder:demo',
    notes: [
      {
        id: 'a',
        filePath: 'src/a.ts',
        startLine: null,
        lineNumber: 2,
        body: 'Check this',
        source: 'diff'
      }
    ]
  }
  report(null, evidence)
  expect(ensurePluginsInitialized).not.toHaveBeenCalled()
  service = { wantsEvent, emitEvent } as unknown as PluginService
  report(null, evidence)
  expect(emitEvent).not.toHaveBeenCalled()
  wantsEvent.mockReturnValue(true)
  report(null, { ...evidence, notes: [{ ...evidence.notes[0], body: 'x'.repeat(4097) }] })
  expect(emitEvent).not.toHaveBeenCalled()
  report(null, { ...evidence, selectedText: 'not part of this event' })
  expect(emitEvent).toHaveBeenCalledExactlyOnceWith('review.notes.sent', evidence)
})
