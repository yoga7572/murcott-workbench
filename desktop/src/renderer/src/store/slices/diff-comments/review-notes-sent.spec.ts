import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  diffCommentSendKey,
  holdNotesForSend
} from '@/components/notes/delivery/notes-send-in-flight'
import { createStore, host, note, OWNER, shown, WT } from './diff-comment-host.test-fixture'
import { PLUGIN_HOST_TEXT_MAX_LENGTH } from '../../../../../shared/plugins/workers/plugin-host-api-workspace-methods'

const reviewNotesSent = vi.fn(async (_payload: unknown) => undefined)
let previousPlugins: PropertyDescriptor | undefined
vi.mock('sonner', () => ({
  toast: { info: vi.fn(), success: vi.fn(), error: vi.fn(), dismiss: vi.fn() }
}))

beforeEach(() => {
  vi.clearAllMocks()
  host.ignoresCleanup = false
  host.gate = null
  host.dropNextAck = false
  // The existing send/cleanup entry point must report through the desktop plugin bridge.
  previousPlugins = Object.getOwnPropertyDescriptor(window.api, 'plugins')
  Object.assign(window.api, { plugins: { reviewNotesSent } })
})

afterEach(() => {
  if (previousPlugins) {
    Object.defineProperty(window.api, 'plugins', previousPlugins)
  } else {
    Reflect.deleteProperty(window.api, 'plugins')
  }
})

describe('review note delivery events', () => {
  it('reports both successfully delivered snapshots in one event', async () => {
    const a = { ...note('sent-a'), filePath: 'src/a.ts', startLine: 2, lineNumber: 4 }
    const b = {
      ...note('sent-b', 'check this'),
      filePath: 'src/b.md',
      lineNumber: 8,
      source: 'markdown' as const
    }
    const store = createStore([a, b])
    const outcome = Promise.withResolvers<{ delivered: boolean }>()
    let cleanup: Promise<boolean> | undefined
    holdNotesForSend(
      [diffCommentSendKey(OWNER, a), diffCommentSendKey(OWNER, b)],
      outcome.promise,
      () => {
        cleanup = store.getState().clearDeliveredDiffComments(OWNER, [a, b])
      }
    )
    outcome.resolve({ delivered: true })
    await outcome.promise
    expect(await cleanup).toBe(true)
    expect(reviewNotesSent).toHaveBeenCalledExactlyOnceWith({
      workspaceId: WT,
      notes: [
        {
          id: a.id,
          filePath: a.filePath,
          startLine: 2,
          lineNumber: 4,
          body: a.body,
          source: 'diff'
        },
        {
          id: b.id,
          filePath: b.filePath,
          startLine: null,
          lineNumber: 8,
          body: b.body,
          source: 'markdown'
        }
      ]
    })
    expect(shown(store)).toEqual([])
  })

  it('does not report refused deliveries or a user deleting notes', async () => {
    const a = note('refused-a')
    const store = createStore([a])
    holdNotesForSend(
      [diffCommentSendKey(OWNER, a)],
      Promise.resolve({ delivered: false }),
      () => void store.getState().clearDeliveredDiffComments(OWNER, [a])
    )
    await Promise.resolve()
    expect(shown(store)).toEqual([a])
    await store.getState().deleteDiffComment(OWNER, a.id)
    expect(shown(store)).toEqual([])
    expect(reviewNotesSent).not.toHaveBeenCalled()
  })

  it('reports before failed cleanup and does not report its retry a second time', async () => {
    const a = note('retry-a')
    const store = createStore([a])
    host.ignoresCleanup = true
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [a])).toBe(false)
    expect(reviewNotesSent).toHaveBeenCalledTimes(1)
    expect(shown(store)[0]?.sentAt).toBeGreaterThan(0)
    host.ignoresCleanup = false
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [a])).toBe(true)
    expect(reviewNotesSent).toHaveBeenCalledTimes(1)
    expect(shown(store)).toEqual([])
  })

  it('reports sent text even if a note was edited or removed while the send was running', async () => {
    const a = note('edited-a')
    const b = note('removed-b')
    const store = createStore([a, b])
    await store.getState().updateDiffComment(OWNER, a.id, 'Changed after send')
    await store.getState().deleteDiffComment(OWNER, b.id)
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [a, b])).toBe(true)
    expect(reviewNotesSent).toHaveBeenCalledTimes(1)
    expect(reviewNotesSent.mock.calls[0][0]).toMatchObject({
      notes: [
        { id: a.id, body: a.body },
        { id: b.id, body: b.body }
      ]
    })
    expect(shown(store).map((n) => n.body)).toEqual(['Changed after send'])
  })

  it('does not replay a persisted sent note after a store is restored', async () => {
    const a = { ...note('already-sent'), sentAt: 12 }
    const store = createStore([a])
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [a])).toBe(true)
    expect(reviewNotesSent).not.toHaveBeenCalled()
    expect(shown(store)).toEqual([])
  })

  it('a host without the new bridge still removes a delivered note', async () => {
    const a = note('old-host')
    const store = createStore([a])
    Object.assign(window.api, { plugins: {} })
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [a])).toBe(true)
    expect(shown(store)).toEqual([])
    expect(reviewNotesSent).not.toHaveBeenCalled()
  })

  it('uses the existing plugin text limit without splitting astral characters', async () => {
    const a = note('long-a', 'x'.repeat(PLUGIN_HOST_TEXT_MAX_LENGTH - 2) + '🍇尾')
    const store = createStore([a])
    expect(await store.getState().clearDeliveredDiffComments(OWNER, [a])).toBe(true)
    expect(reviewNotesSent).toHaveBeenCalledExactlyOnceWith({
      workspaceId: WT,
      notes: [
        {
          id: a.id,
          filePath: a.filePath,
          startLine: null,
          lineNumber: 1,
          body: 'x'.repeat(PLUGIN_HOST_TEXT_MAX_LENGTH - 2) + '…',
          source: 'diff'
        }
      ]
    })
  })
})
