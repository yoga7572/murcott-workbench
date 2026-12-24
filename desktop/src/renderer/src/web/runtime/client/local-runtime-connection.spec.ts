// @vitest-environment happy-dom
import { WebSocket as NodeWebSocket } from 'ws'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { startDevHost } from '../../../../../../../shell/window/dev-host.mjs'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeHostStatusSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import {
  hasStandInLocalResponses,
  localResponseSources,
  resetLocalResponseSourcesForTests
} from './local-response-sources'
import { registerLocalRuntimeEndpoint } from './local-runtime-connection'
import { WebRuntimeClient } from './web-runtime-client'

type DevHost = {
  port: number
  runtimeId: string
  sockets: {
    clients: Set<NodeWebSocket>
    on: (event: string, run: (ws: NodeWebSocket) => void) => void
  }
  close: () => Promise<void>
}

const TOKEN = 'test-token'
const DEMO = {
  'status.get': { result: { runtimeId: 'replaced-by-host', graphStatus: 'ready' } },
  'demo.ticks': {
    events: [
      { type: 'tick', n: 1 },
      { type: 'tick', n: 2 }
    ],
    end: true
  },
  'demo.open': { events: [{ type: 'ready' }] }
}
const UNUSED_HOST_KEY = `${'A'.repeat(43)}=`

let host: DevHost
let clients: WebRuntimeClient[]
let received: Record<string, unknown>[]

async function startHost(port = 0): Promise<void> {
  host = await startDevHost({ token: TOKEN, staticDir: '/nonexistent', port, demo: DEMO })
}

function connect(
  options: ConstructorParameters<typeof WebRuntimeClient>[1] = {},
  token = TOKEN
): WebRuntimeClient {
  const endpoint = `ws://127.0.0.1:${host.port}/rpc?t=${token}`
  registerLocalRuntimeEndpoint(endpoint)
  const client = new WebRuntimeClient(
    {
      endpoint,
      hostPublicKeyB64: UNUSED_HOST_KEY,
      credential: { kind: 'token', deviceToken: 'must-not-be-sent' }
    },
    options
  )
  clients.push(client)
  return client
}

beforeEach(async () => {
  clients = []
  received = []
  await startHost()
  const origin = (): string => `http://127.0.0.1:${host.port}`
  // A browser sets Origin itself; Node's client has to be told.
  class PageWebSocket extends NodeWebSocket {
    constructor(url: string) {
      super(url, { origin: origin() })
    }
    override send(data: never): void {
      if (typeof data === 'string') {
        received.push(JSON.parse(data))
      }
      super.send(data)
    }
  }
  vi.stubGlobal('WebSocket', PageWebSocket)
})

afterEach(async () => {
  for (const client of clients) {
    client.close({ notifySubscriptions: false })
  }
  registerLocalRuntimeEndpoint(null)
  resetLocalResponseSourcesForTests()
  await host.close()
  vi.unstubAllGlobals()
})

it('answers a call with the response envelope, over the plain frame of the contract', async () => {
  const response = await connect().call('repo.listThings', { a: 1 })
  expect(response).toMatchObject({
    ok: true,
    result: [],
    _meta: { runtimeId: host.runtimeId, source: 'default' }
  })
  expect(received).toEqual([{ id: response.id, method: 'repo.listThings', params: { a: 1 } }])
})

it('hands a failure over as an envelope instead of throwing', async () => {
  const error = { code: 'nope', message: 'No.' }
  host.sockets.on('connection', (ws) => {
    ws.removeAllListeners('message')
    ws.on('message', (data: Buffer) => {
      const { id } = JSON.parse(data.toString())
      ws.send(JSON.stringify({ id, ok: false, error, _meta: { runtimeId: host.runtimeId } }))
    })
  })
  await expect(connect().call('demo.fails')).resolves.toMatchObject({
    ok: false,
    error,
    _meta: { runtimeId: host.runtimeId }
  })
})

it('delivers every event of a subscription, then its end', async () => {
  const results: unknown[] = []
  await new Promise<void>((resolve, reject) => {
    void connect()
      .subscribe(
        'demo.ticks',
        { from: 0 },
        {
          onResponse: (response: RuntimeRpcResponse<unknown>) =>
            results.push(response.ok ? response.result : response.error),
          onError: (error) => reject(new Error(error.message)),
          onClose: resolve
        }
      )
      .catch(reject)
  })
  expect(results).toEqual([{ type: 'tick', n: 1 }, { type: 'tick', n: 2 }, { type: 'end' }])
  expect(received).toMatchObject([{ method: 'demo.ticks', params: { from: 0 }, stream: true }])
})

it('carries binary both ways on the connection of the subscription', async () => {
  const fromPage: Buffer[] = []
  host.sockets.on('connection', (ws) => {
    ws.on('message', (data: Buffer, isBinary: boolean) => {
      if (isBinary) {
        fromPage.push(data)
        ws.send(Buffer.from([9, 8, 7]))
      }
    })
  })
  const binary: number[][] = []
  const opened = vi.fn()
  const subscription = await connect().subscribe('demo.open', null, {
    onResponse: opened,
    onBinary: (bytes) => binary.push([...bytes])
  })
  await vi.waitFor(() => expect(opened).toHaveBeenCalled())
  subscription.sendBinary(new Uint8Array([1, 2, 3]))
  await vi.waitFor(() => expect(binary).toEqual([[9, 8, 7]]))
  expect(fromPage.map((data) => [...data])).toEqual([[1, 2, 3]])
  // Unsubscribing closes that connection, which is how the host learns of it.
  const before = host.sockets.clients.size
  subscription.unsubscribe()
  await vi.waitFor(() => expect(host.sockets.clients.size).toBe(before - 1))
})

it('counts the answers of calls and subscriptions by method and source', async () => {
  const client = connect()
  await client.call('status.get')
  await client.call('status.get')
  await client.call('repo.listThings')
  await new Promise<void>((resolve, reject) => {
    void client
      .subscribe('demo.ticks', null, { onResponse: () => {}, onClose: resolve })
      .catch(reject)
  })
  expect(hasStandInLocalResponses()).toBe(true)
  expect(localResponseSources()).toEqual([
    { method: 'status.get', latest: 'demo', counts: { demo: 2 } },
    { method: 'repo.listThings', latest: 'default', counts: { default: 1 } },
    { method: 'demo.ticks', latest: 'demo', counts: { demo: 3 } }
  ])
})

it('reconnects by itself, with a new epoch and the new runtime id', async () => {
  const client = connect()
  const first = await client.call('status.get')
  const epoch = client.connectionEpoch
  const { port, runtimeId } = host
  await host.close()
  await startHost(port)
  // A call that meets the closing socket is rejected, as with the paired client; the next gets in.
  const second = await vi.waitFor(() => client.call('status.get'), { timeout: 30_000 })
  expect(client.connectionEpoch).toBeGreaterThan(epoch)
  expect(first._meta?.runtimeId).toBe(runtimeId)
  expect(second._meta?.runtimeId).toBe(host.runtimeId)
  expect(host.runtimeId).not.toBe(runtimeId)
})

it('gives status.get back with the runtime id, through the status owner', async () => {
  const snapshots: RuntimeHostStatusSnapshot[] = []
  const verified = vi.fn()
  const client = connect({
    status: {
      environmentId: 'murcott-local',
      pairingRevision: 1,
      publish: (snapshot) => snapshots.push(snapshot),
      verified
    }
  })
  const response = await client.call('status.get')
  expect(response).toMatchObject({
    ok: true,
    result: { runtimeId: host.runtimeId },
    _meta: { runtimeId: host.runtimeId }
  })
  expect(verified).toHaveBeenCalled()
  expect(snapshots.length).toBeGreaterThan(0)
})

it('does not get in with a wrong token', async () => {
  const client = connect({ reconnect: false }, 'wrong')
  await expect(client.call('status.get', undefined, { timeoutMs: 2_000 })).rejects.toThrow()
  expect(host.sockets.clients.size).toBe(0)
})

it('never treats another endpoint as local, and never accepts one off this machine', () => {
  expect(() => registerLocalRuntimeEndpoint('ws://192.168.1.5:80/rpc')).toThrow('127.0.0.1')
})
