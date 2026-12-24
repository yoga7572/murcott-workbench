import {
  saveStoredWebRuntimeEnvironment,
  type StoredWebRuntimeEnvironment
} from './pairing/web-runtime-environment'
import { registerLocalRuntimeEndpoint } from './runtime/client/local-runtime-connection'
import { THIS_COMPUTER_ENVIRONMENT_ID } from '../lib/files/os-open/this-computer-host'

// Why fixed: the id names this host in stored workspace state, so it must survive restarts.
const LOCAL_ENVIRONMENT_ID = THIS_COMPUTER_ENVIRONMENT_ID
const TOKEN_STORAGE_KEY = 'murcott.local.hostToken'
// The connection type requires a well-formed host key; the local protocol never uses it.
const UNUSED_HOST_KEY_B64 = `${'A'.repeat(43)}=`

/**
 * The shell window opens `local-index.html#t=<token>`. The fragment never reaches the server;
 * the token is kept for this tab only, so that an in-app reload still connects.
 */
export function takeLocalHostToken(win: Window): string | null {
  const fromHash = new URLSearchParams(win.location.hash.slice(1)).get('t')
  if (fromHash) {
    win.sessionStorage.setItem(TOKEN_STORAGE_KEY, fromHash)
    win.history.replaceState(null, '', win.location.pathname)
    return fromHash
  }
  return win.sessionStorage.getItem(TOKEN_STORAGE_KEY)
}

export function installLocalRuntimeEnvironment(host: string, token: string): void {
  const endpoint = `ws://${host}/rpc?t=${encodeURIComponent(token)}`
  registerLocalRuntimeEndpoint(endpoint)
  const now = Date.now()
  const environment: StoredWebRuntimeEnvironment = {
    id: LOCAL_ENVIRONMENT_ID,
    name: 'Murcott',
    createdAt: now,
    updatedAt: now,
    lastUsedAt: null,
    runtimeId: null,
    // Memory only: the token is good for one host start.
    sessionOnly: true,
    preferredEndpointId: 'local',
    endpoints: [
      {
        id: 'local',
        kind: 'websocket',
        label: 'WebSocket',
        endpoint,
        deviceToken: '',
        publicKeyB64: UNUSED_HOST_KEY_B64
      }
    ]
  }
  saveStoredWebRuntimeEnvironment(environment)
}
