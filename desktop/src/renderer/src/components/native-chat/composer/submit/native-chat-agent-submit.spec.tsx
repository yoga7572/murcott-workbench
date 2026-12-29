// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import * as rpc from '@/runtime/rpc/calls/runtime-rpc-call'
import { sendRuntimePtyInputVerified } from '@/runtime/hosted-terminals/input/runtime-terminal-verified-input'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'
import {
  sendNativeChatMessage,
  type NativeChatSendHandle
} from '../../session/terminal/send/native-chat-runtime-send'
import { useNativeChatPtyComposerSend } from './use-native-chat-pty-composer-send'

vi.mock('@/components/native-chat/telemetry/native-chat-telemetry', () => ({
  emitNativeChatMessageSent: vi.fn()
}))

const host = { id: 'murcott-local', createdAt: 1 }
const ptyId = 'remote:murcott-local@@term_one'

beforeEach(() => {
  replaceRuntimeEnvironmentRevisions([host])
  vi.useFakeTimers()
})
afterEach(() => {
  cleanup()
  replaceRuntimeEnvironmentRevisions([])
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function composer(draft: string, images: string[] = []) {
  const notice = vi.fn()
  const typed: string[] = []
  const outcomes: string[] = []
  const handles: NativeChatSendHandle[] = []
  let blocked = false
  let loseAck = false
  let beforeAdmission: (() => void) | undefined
  vi.spyOn(rpc, 'callRuntimeRpc').mockImplementation(async (_target, method, params, options) => {
    if (method !== 'terminal.send') {
      throw new Error('unexpected RPC')
    }
    const { text, requireAgentStatus } = params as { text: string; requireAgentStatus?: string }
    beforeAdmission?.()
    options?.beforeSend?.()
    const accepted = !(blocked && requireAgentStatus === 'sendable')
    if (accepted) {
      typed.push(text)
    }
    if (loseAck) {
      throw new Error('unknown delivery')
    }
    return { send: { accepted, bytesWritten: accepted ? text.length : 0 } }
  })
  const { result } = renderHook(() =>
    useNativeChatPtyComposerSend({
      agent: 'claude',
      draft,
      imageAttachments: images.map((path) => ({ path })),
      disabled: false,
      launchDraftResolved: true,
      resolveTarget: () => ({ ptyId }),
      readTerminalDraft: () => (typed.length ? null : ''),
      classifySend: () => 'chat',
      onOptimisticSend: () => 'pending',
      optimisticSendOutcome: {
        reject: () => outcomes.push('rejected'),
        holdUnconfirmed: () => outcomes.push('unconfirmed')
      },
      sessionOptionsSurface: null,
      draftScopeKey: 'test:pane',
      terminalTabId: 'test',
      trackPendingSend: (handle) => handles.push(handle),
      setDraft: vi.fn(),
      setCaret: vi.fn(),
      clearSkillOrigin: vi.fn(),
      clearImageAttachments: vi.fn(),
      setNotice: notice
    })
  )
  return {
    typed,
    notice,
    outcomes,
    block: () => {
      blocked = true
    },
    loseAck: () => {
      loseAck = true
    },
    reassignBeforeAdmission: () => {
      beforeAdmission = () => {
        replaceRuntimeEnvironmentRevisions([])
        replaceRuntimeEnvironmentRevisions([host])
      }
    },
    async send(retry?: { text: string; imagePaths?: string[] }) {
      await act(async () => {
        result.current(retry)
      })
      return handles.at(-1)!
    }
  }
}

it('keeps unhandled Claude commands out of the project terminal, including retries', async () => {
  const c = composer('/unknownFixture')
  await c.send()
  await c.send({ text: '   /model opus' })
  await vi.advanceTimersByTimeAsync(6000)
  expect(c.typed).toEqual([])
  expect(c.notice).toHaveBeenCalledTimes(2)
  expect(c.notice.mock.calls[0][0]).toContain('/clear')
})

it.each(['/clear', '/Users/me/project'])('lets the user send %s', async (text) => {
  const c = composer(text)
  const handle = await c.send()
  await vi.advanceTimersByTimeAsync(6000)
  expect(await handle.outcome).toBe('submitted')
  expect(c.typed[0]).toBe(text)
})

it('submits once on a healthy seat and stops after an unacknowledged paste', async () => {
  const c = composer('first')
  const first = await c.send()
  await vi.advanceTimersByTimeAsync(6000)
  expect(await first.outcome).toBe('submitted')
  expect(c.typed).toEqual(['first', '\r'])
  c.typed.length = 0
  c.loseAck()
  const next = await c.send()
  await vi.advanceTimersByTimeAsync(6000)
  expect(await next.outcome).toBe('uncertain')
  expect(c.typed).toEqual(['first'])
  expect(c.outcomes).toEqual(['unconfirmed'])
})

it('never redirects a guarded write without a host to the local PTY', async () => {
  expect(
    await sendRuntimePtyInputVerified('remote:murcott-local@@', '\r', 'driving', {
      requireAgentStatus: 'sendable'
    })
  ).toBe(false)
})

it('stops a pending submit and the queued retry but preserves a deliberate answer on the same PTY', async () => {
  const c = composer('first')
  const first = await c.send()
  const next = await c.send({ text: 'second' })
  expect(c.typed).toEqual(['first'])
  c.block()
  await vi.advanceTimersByTimeAsync(6000)
  expect(c.typed).toEqual(['first'])
  expect(await first.outcome).toBe('not-submitted')
  expect(await next.outcome).toBe('not-submitted')
  expect(c.outcomes).not.toContain('unconfirmed')
  const answer = sendNativeChatMessage(ptyId, 'chosen', {
    clearInput: '',
    onDeliverySettled: vi.fn()
  })
  await vi.advanceTimersByTimeAsync(6000)
  expect(await answer.outcome).toBe('submitted')
  expect(c.typed).toEqual(['first', 'chosen', '\r'])
})

it('leaves only the pasted image when the new prompt precedes the caption', async () => {
  const c = composer('caption', ['/fixture.png'])
  const handle = await c.send()
  const image = ['\x1b[200~/fixture.png\x1b[201~ ']
  expect(c.typed).toEqual(image)
  c.block()
  await vi.advanceTimersByTimeAsync(6000)
  expect(await handle.outcome).toBe('not-submitted')
  expect(c.typed).toEqual(image)
})

it('does not submit an image-only retry when the terminal starts waiting after its paste', async () => {
  const c = composer('')
  const handle = await c.send({ text: '', imagePaths: ['/fixture.png'] })
  expect(c.typed).toEqual(['\x1b[200~/fixture.png\x1b[201~'])
  c.block()
  await vi.advanceTimersByTimeAsync(6000)
  expect(await handle.outcome).toBe('not-submitted')
  expect(c.typed).toEqual(['\x1b[200~/fixture.png\x1b[201~'])
})

it('does not clear or submit after cancellation or replacement of the host registration', async () => {
  const c = composer('first')
  const one = await c.send()
  one.cancel()
  await vi.advanceTimersByTimeAsync(6000)
  expect(c.typed).toEqual(['first'])
  c.typed.length = 0
  const two = await c.send()
  c.reassignBeforeAdmission()
  await vi.advanceTimersByTimeAsync(6000)
  expect(await two.outcome).toBe('not-submitted')
  expect(c.typed).toEqual(['first'])
})
