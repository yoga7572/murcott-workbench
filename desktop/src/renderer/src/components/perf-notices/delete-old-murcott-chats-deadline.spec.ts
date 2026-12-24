import { afterEach, expect, it, vi } from 'vitest'
import { requestOldMurcottChatDeletion } from './DeleteOldMurcottChatsDialog'
import type { OldMurcottChatsDeletion } from '../../../../shared/workspace-cleanup/old-murcott-chats'

const settings = vi.hoisted(() => ({ deleteMurcottChatsWithWorkspace: true }))
vi.mock('@/store/index', () => ({ useAppStore: { getState: () => ({ settings }) } }))

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  settings.deleteMurcottChatsWithWorkspace = true
})

it('keeps the outcome uncertain when the setting write outlasts the renderer deadline', async () => {
  vi.useFakeTimers()
  settings.deleteMurcottChatsWithWorkspace = false
  const reply = Promise.withResolvers<{ ok: true; result: OldMurcottChatsDeletion }>()
  vi.stubGlobal('window', { api: { runtime: { call: () => reply.promise } } })
  const result = requestOldMurcottChatDeletion('preview')
  await vi.advanceTimersByTimeAsync(600_000)
  settings.deleteMurcottChatsWithWorkspace = true
  reply.resolve({ ok: true, result: { status: 'done', deleted: 1, bytes: 1024, left: 0 } })
  expect(await result).toEqual({ status: 'reply-unknown' })
})

it('reports uncertainty when the host reply is missing even with the setting on', async () => {
  vi.useFakeTimers()
  const reply = Promise.withResolvers<{ ok: true; result: OldMurcottChatsDeletion }>()
  vi.stubGlobal('window', { api: { runtime: { call: () => reply.promise } } })
  const result = requestOldMurcottChatDeletion('preview')
  await vi.advanceTimersByTimeAsync(600_000)
  expect(await result).toEqual({ status: 'reply-unknown' })
  reply.resolve({ ok: true, result: { status: 'done', deleted: 1, bytes: 1024, left: 0 } })
})
