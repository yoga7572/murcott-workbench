import type { PairedE2EEClientHandshake } from '../../../../../shared/remote-runtime/e2ee/paired-e2ee-client-handshake'
import { observeLocalResponses } from './local-response-sources'
import type { WebRuntimePendingRequest } from './web-runtime-connection-frame-router'
import type { WebRuntimeTransportSubscription } from './web-runtime-subscription-contract'
import type { WebRuntimeConnectionTimers } from './web-runtime-connection-timers'
import type { WebRuntimeConnectionTransport } from './web-runtime-connection-transport'

// Why a registry and not a URL test: only the endpoint the shell window handed over may skip
// encryption. A paired remote host keeps its handshake even when it is reached over loopback.
let localEndpoint: string | null = null

/** Marks the one endpoint that speaks the Murcott host's plaintext loopback protocol. */
export function registerLocalRuntimeEndpoint(endpoint: string | null): void {
  if (endpoint !== null && new URL(endpoint).hostname !== '127.0.0.1') {
    throw new Error('The local Murcott host must be on 127.0.0.1.')
  }
  localEndpoint = endpoint
}

export function isLocalRuntimeEndpoint(endpoint: string): boolean {
  return localEndpoint !== null && endpoint === localEndpoint
}

/** Frames go over the wire as they are; there is no hello and no auth step to run. */
export const PLAINTEXT_LOCAL_HANDSHAKE: PairedE2EEClientHandshake = {
  framing: 'legacy',
  channel: {
    sealText: (plaintext) => plaintext,
    openText: (frame) => frame,
    sealBinary: (plaintext) => new Uint8Array(plaintext),
    openBinary: (frame) => frame
  },
  helloText: () => '',
  acceptReadyText: () => 'accepted',
  transcriptHashB64: () => null,
  sealAuth: () => Promise.reject(new Error('The local Murcott host has no auth step.')),
  classifyAuthReply: () => ({ kind: 'authenticated' })
}

/**
 * The request frame of the local protocol: no device token, and `stream` on subscriptions.
 * Its answers are counted by where the host took them from.
 */
export function localRuntimeRequestFrame(
  message: unknown,
  subscriptions: ReadonlyMap<string, WebRuntimeTransportSubscription>,
  pending: ReadonlyMap<string, WebRuntimePendingRequest>
): { id: string; method: string; params?: unknown; stream?: true } {
  const { id, method, params } = message as { id: string; method: string; params?: unknown }
  observeLocalResponses(id, pending, subscriptions)
  return { id, method, params, ...(subscriptions.has(id) ? { stream: true as const } : {}) }
}

export function installLocalRuntimeSocket({
  socket,
  timers,
  owner,
  noteInboundFrame,
  rejectUnavailable,
  connected
}: {
  socket: WebSocket
  timers: WebRuntimeConnectionTimers
  owner: Pick<
    WebRuntimeConnectionTransport,
    'ws' | 'state' | 'handshake' | 'setState' | 'handleSocketClosed' | 'handleSocketMessage'
  >
  noteInboundFrame: () => void
  rejectUnavailable: () => void
  connected: () => void
}): void {
  owner.setState('connecting')
  timers.arm('connect', 12_000, () => {
    if (owner.ws === socket && socket.readyState === WebSocket.CONNECTING) {
      socket.close()
      owner.handleSocketClosed(socket)
    }
  })
  socket.onopen = () => {
    if (owner.ws !== socket) {
      return
    }
    timers.clear('connect')
    owner.handshake = PLAINTEXT_LOCAL_HANDSHAKE
    connected()
  }
  socket.onmessage = (event) => {
    if (owner.ws !== socket) {
      return
    }
    noteInboundFrame()
    void owner.handleSocketMessage(event.data, socket)
  }
  socket.onclose = (event?: CloseEvent) => owner.handleSocketClosed(socket, event?.code)
  socket.onerror = () => {
    if (owner.ws === socket && owner.state === 'connecting') {
      rejectUnavailable()
    }
  }
}
