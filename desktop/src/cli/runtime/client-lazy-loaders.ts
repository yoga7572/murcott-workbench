// Lazy-load offline launch and remote pairing modules so local CLI calls skip those dependencies (#60342).
export const loadWebSocketTransport = async () =>
  await import('./connection/websocket-transport.js')

export const loadOpenLocalMurcott = async () =>
  (await import('./app-launch/open-local-murcott.js')).openLocalMurcott

export const loadResolveRemoteConnection = async () =>
  (await import('./pairing/runtime-remote-pairing.js')).resolveRemoteConnection

export const loadRemoteRuntimeCompatGate = async () =>
  (await import('./connection/remote-runtime-compat-gate.js')).RemoteRuntimeCompatGate
