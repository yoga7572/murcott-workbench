// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'
import { toRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import { toWebTerminalSurfaceTabId } from '../../../../../shared/workspace-layout/terminal-surface-id'
import { useNativeChatPendingDelivery } from '../session/terminal/delivery/use-native-chat-pending-delivery'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { nativeChatComposerDraftWritesSettled } from './native-chat-composer-draft-persistence'
import {
  deleteNativeChatComposerDraftsForTab,
  deleteNativeChatComposerDraftsOwnedBy
} from './native-chat-composer-draft-removal'
import {
  createMemoryNativeChatComposerDraftStorage,
  setNativeChatComposerDraftStorageForTests
} from './native-chat-composer-draft-storage'
import {
  updateNativeChatComposerDraft,
  readNativeChatComposerDraft
} from './native-chat-composer-draft-store'
import { clearNativeChatComposerDraftsForTests } from './native-chat-draft-reset'
import {
  discardNativeChatRecovery,
  editNativeChatRecovery,
  nativeChatRecoveryScope,
  readNativeChatRecoveries,
  trackNativeChatRecovery
} from './native-chat-pty-recovery'

const tab = toWebTerminalSurfaceTabId('45669981-e0da-4693-8e41-bfbcf2f79a31')
const pane = `${tab}:8f48ad4a-d863-4c0a-bc92-9ead003e470c`
const local = () => toRemoteRuntimePtyId(`term_${createNonSecureContextUuid()}`, 'murcott-local')
const target = {
  workspaceId: 'repo::/fixture/project',
  paneKey: pane,
  sessionId: 'session-a',
  ptyId: local()
}
const body = 'Check the first line\nthen the second'
let storage: ReturnType<typeof createMemoryNativeChatComposerDraftStorage>
const start = async () => {
  await nativeChatComposerDraftWritesSettled()
  clearNativeChatComposerDraftsForTests()
  setNativeChatComposerDraftStorageForTests(storage)
  await hydrateNativeChatComposerDrafts()
}
beforeEach(async () => {
  storage = createMemoryNativeChatComposerDraftStorage()
  await start()
})
afterEach(async () => {
  cleanup()
  await nativeChatComposerDraftWritesSettled()
  clearNativeChatComposerDraftsForTests()
  vi.restoreAllMocks()
})

const send = (message: string, outcome: 'submitted' | 'uncertain' | 'not-submitted') => {
  const id = createNonSecureContextUuid()
  updateNativeChatComposerDraft(pane, { text: message }, 'immediate')
  const result = trackNativeChatRecovery(target, id, message, Promise.resolve(outcome))
  updateNativeChatComposerDraft(pane, { text: '' }, 'immediate')
  return result.then(() => id)
}

it('returns the exact unsent text only to its original local pane, workspace, PTY generation and session', async () => {
  expect(
    nativeChatRecoveryScope('claude', pane, target.workspaceId, target.sessionId, target.ptyId)
  ).toEqual(target)
  expect(
    nativeChatRecoveryScope('codex', pane, target.workspaceId, target.sessionId, target.ptyId)
  ).toBeNull()
  expect(nativeChatRecoveryScope('claude', pane, target.workspaceId, null, target.ptyId)).toBeNull()
  expect(
    nativeChatRecoveryScope(
      'claude',
      pane,
      target.workspaceId,
      target.sessionId,
      target.ptyId.replace('murcott-local', 'elsewhere')
    )
  ).toBeNull()
  const id = await send(body, 'not-submitted')
  await start()
  expect(await readNativeChatRecoveries(target)).toMatchObject([
    { id, text: body, delivery: 'rejected' }
  ])
  expect(readNativeChatComposerDraft(pane).text).toBe('')
  for (const change of [
    { workspaceId: 'another' },
    { sessionId: 'session-b' },
    { ptyId: local() },
    { paneKey: `${tab}:${createNonSecureContextUuid()}` }
  ]) {
    expect(await readNativeChatRecoveries({ ...target, ...change })).toEqual([])
  }
  expect(await storage.loadAll()).toEqual(new Map())
  await storage.updateDelivery((rows) => {
    expect(JSON.stringify(rows)).not.toContain('/fixture/project')
    return rows
  })
})

it('does not consume a duplicate on another receipt or matching transcript, and offers no send or edit for uncertain input', async () => {
  const refused = await send(body, 'not-submitted')
  const uncertain = await send(body, 'uncertain')
  await send(body, 'submitted')
  await start()
  const { result, rerender } = renderHook(
    (sessionId: string) =>
      useNativeChatPendingDelivery({
        ...target,
        agent: 'claude',
        session: {
          sessionId,
          messages: [
            {
              id: 'same',
              source: 'scrape',
              role: 'user',
              timestamp: Date.now(),
              blocks: [{ type: 'text', text: body }]
            }
          ]
        }
      }),
    { initialProps: target.sessionId }
  )
  await waitFor(() => expect(result.current.recovered).toHaveLength(2))
  const notice = result.current.notices.get(`pending:${uncertain}`)
  expect(notice?.onDismiss).toBeTypeOf('function')
  expect(notice?.onSend).toBeUndefined()
  expect(notice?.onEdit).toBeUndefined()
  expect(await editNativeChatRecovery(target, uncertain, () => true)).toBe(false)
  act(() => rerender('different'))
  expect(result.current.recovered).toEqual([])
  await discardNativeChatRecovery(target, refused)
  expect(await readNativeChatRecoveries(target)).toMatchObject([
    { id: uncertain, delivery: 'unconfirmed' }
  ])
  expect(readNativeChatComposerDraft(pane).text).toBe('')
})

it('never displaces a newer draft, and retires a rejected copy only after the hand-back is saved', async () => {
  const id = await send(body, 'not-submitted')
  expect(await editNativeChatRecovery(target, id, () => false)).toBe(false)
  expect(readNativeChatComposerDraft(pane).text).toBe('')
  const attempt = editNativeChatRecovery(target, id, () => true)
  updateNativeChatComposerDraft(pane, { text: 'New draft' }, 'immediate')
  expect(await attempt).toBe(false)
  await start()
  expect(readNativeChatComposerDraft(pane).text).toBe('New draft')
  updateNativeChatComposerDraft(pane, { text: '' }, 'immediate')
  expect(await editNativeChatRecovery(target, id, () => true)).toBe(true)
  await start()
  expect(readNativeChatComposerDraft(pane).text).toBe(body)
  expect(await readNativeChatRecoveries(target)).toEqual([])
})

it('drops expired rows, workspace and tab removals even when the final receipt arrives late', async () => {
  const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
  await send(body, 'uncertain')
  clock.mockReturnValue(1_800_086_400_001)
  expect(await readNativeChatRecoveries(target)).toEqual([])
  await send(body, 'not-submitted')
  deleteNativeChatComposerDraftsOwnedBy({
    workspaceId: target.workspaceId,
    executionHostId: 'runtime:other'
  })
  expect(await readNativeChatRecoveries(target)).toHaveLength(1)
  deleteNativeChatComposerDraftsOwnedBy({
    workspaceId: target.workspaceId,
    executionHostId: 'runtime:murcott-local'
  })
  expect(await readNativeChatRecoveries(target)).toEqual([])
  updateNativeChatComposerDraft(pane, { text: body }, 'immediate')
  const receipt = Promise.withResolvers<'not-submitted'>()
  const pending = trackNativeChatRecovery(
    target,
    createNonSecureContextUuid(),
    body,
    receipt.promise
  )
  deleteNativeChatComposerDraftsForTab(tab)
  receipt.resolve('not-submitted')
  await pending
  expect(await readNativeChatRecoveries(target)).toEqual([])
})

it('treats a snapshot before the terminal receipt as unknown, while a confirmed submit clears exactly that attempt', async () => {
  updateNativeChatComposerDraft(pane, { text: body }, 'immediate')
  const receipt = Promise.withResolvers<'submitted'>()
  const id = createNonSecureContextUuid()
  const pending = trackNativeChatRecovery(target, id, body, receipt.promise)
  updateNativeChatComposerDraft(pane, { text: '' }, 'immediate')
  await readNativeChatRecoveries(target)
  const snapshot = createMemoryNativeChatComposerDraftStorage()
  await storage.updateDelivery((rows) => {
    void snapshot.updateDelivery(() => structuredClone(rows))
    return rows
  })
  receipt.resolve('submitted')
  await pending
  expect(await readNativeChatRecoveries(target)).toEqual([])
  storage = snapshot
  await start()
  expect(await readNativeChatRecoveries(target)).toMatchObject([
    { id, text: body, delivery: 'unconfirmed' }
  ])
  expect(readNativeChatComposerDraft(pane).text).toBe('')
})

it('keeps a late refusal on the original terminal after switching the same pane to another PTY', async () => {
  const { result, rerender } = renderHook(
    (ptyId: string) =>
      useNativeChatPendingDelivery({
        ...target,
        ptyId,
        agent: 'claude',
        session: { sessionId: target.sessionId, messages: [] }
      }),
    { initialProps: target.ptyId }
  )
  const origin = result.current
  updateNativeChatComposerDraft(pane, { text: body }, 'immediate')
  const receipt = Promise.withResolvers<'not-submitted'>()
  let id = ''
  act(() => {
    id = origin.record(body)
    origin.retain?.(id, pane, target.ptyId, body, receipt.promise)
  })
  updateNativeChatComposerDraft(pane, { text: '' }, 'immediate')
  rerender(local())
  act(() => {
    origin.reject(id)
    receipt.resolve('not-submitted')
  })
  expect(result.current.pending).toEqual([])
  await waitFor(async () =>
    expect(await readNativeChatRecoveries(target)).toMatchObject([{ id, delivery: 'rejected' }])
  )
  expect(result.current.recovered).toEqual([])
  rerender(target.ptyId)
  await waitFor(() => expect(result.current.recovered).toMatchObject([{ id, text: body }]))
  expect(result.current.pending).toEqual([])
  act(() => result.current.notices.get(`pending:${id}`)?.onDismiss?.())
  await waitFor(() => expect(result.current.recovered).toEqual([]))
  expect(await readNativeChatRecoveries(target)).toEqual([])
})

it('keeps a bounded set without displacing an earlier failed copy when full', async () => {
  const first = await send(body, 'not-submitted')
  for (let index = 1; index <= 8; index++) {
    await send(`attempt ${index}`, 'uncertain')
  }
  const entries = await readNativeChatRecoveries(target)
  expect(entries).toHaveLength(8)
  expect(entries[0]?.id).toBe(first)
  expect(entries.at(-1)?.text).toBe('attempt 7')
})

it('excludes launch seeds, files, credential-like text and assembly output from recovery', async () => {
  for (const text of ['read /fixture/report', 'password=example', 'a'.repeat(65537)]) {
    await send(text, 'uncertain')
  }
  for (const change of [
    { text: body, images: [{ id: 'a', path: '/fixture/image' }] },
    { text: 'other', images: [] },
    { text: body, unsavedText: body }
  ]) {
    updateNativeChatComposerDraft(pane, change, 'immediate')
    await trackNativeChatRecovery(
      target,
      createNonSecureContextUuid(),
      body,
      Promise.resolve('not-submitted')
    )
  }
  expect(await readNativeChatRecoveries(target)).toEqual([])
})
