import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { toRemoteRuntimePtyId } from '../../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { createRemoteRuntimeTransportMocks } from '../remote/remote-runtime-pty-transport-test-harness'
import type { MultiplexSubscriptionCallbacks } from '../remote/remote-runtime-pty-transport-stream-fixtures'

vi.mock('@/store/index', () => ({ useAppStore: { getState: vi.fn() } }))

let subscriptionCallbacks: MultiplexSubscriptionCallbacks = null
let resolvedPaneHandle = 'terminal-1'
const { latestSubscribePayload, subscribeFrameCount, resetRemoteRuntimeTransport } =
  createRemoteRuntimeTransportMocks({
    getCallbacks: () => subscriptionCallbacks,
    setCallbacks: (callbacks) => {
      subscriptionCallbacks = callbacks
    },
    getResolvedPaneHandle: () => resolvedPaneHandle,
    setResolvedPaneHandle: (handle) => {
      resolvedPaneHandle = handle
    }
  })

beforeEach(() => resetRemoteRuntimeTransport())

it('a tab whose terminal is over says so once, keeps the tab, and does not ask again', async () => {
  const { createRemoteRuntimePtyTransport } = await import('./remote-runtime-pty-transport')
  const onPtyExit = vi.fn()
  const onError = vi.fn()
  const transport = createRemoteRuntimePtyTransport('env-1', {
    worktreeId: 'wt-1',
    tabId: 'web-terminal-host-tab-1',
    leafId: 'pane:1',
    onPtyExit
  })
  onTestFinished(() => transport.destroy?.())
  transport.attach({
    existingPtyId: toRemoteRuntimePtyId('terminal-1', 'env-1'),
    cols: 80,
    rows: 24,
    callbacks: { onError }
  })
  await vi.waitFor(() => expect(subscribeFrameCount()).toBe(1))
  // What core/pane/streams.mjs answers for a terminal that is over (tests/pane-streams.test.mjs).
  const streamId = latestSubscribePayload().streamId
  vi.useFakeTimers()
  onTestFinished(() => void vi.useRealTimers())
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: { type: 'error', streamId, message: 'terminal_has_ended' }
  })
  subscriptionCallbacks?.onResponse({
    ok: true,
    result: { type: 'end', streamId, verdict: 'unverifiable' }
  })
  await vi.advanceTimersByTimeAsync(120_000)
  expect(subscribeFrameCount()).toBe(1)
  expect(onError.mock.calls.map(([message]) => message)).toEqual(['terminal_has_ended'])
  expect(onPtyExit).not.toHaveBeenCalled()
  expect(transport.isConnected()).toBe(false)
})
