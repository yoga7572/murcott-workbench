import { findSqliteRuntimeTests } from './vitest-sqlite-runtime-scan.mjs'

// SQLite publication, native bindings, worker IPC, socket liveness, and V8 retention use Node.
const NODE_RUNTIME_INCLUDE = [
  // Oxlint's RuleTester requires Node's native AST transfer.
  'config/oxlint-plugins/host-env-bootstrap-guard.spec.mjs',
  // Counts Node filesystem calls through live ESM builtins, matching Electron main.
  'src/shared/agent-hook-listener/claude-session-continuation.performance.spec.ts',
  'src/main/codex/history/bridges/codex-session-bridge.performance.spec.ts',
  // The parse cache persists through node:sqlite.
  'src/main/ai-vault/parse-cache/session-parse-cache-persistence.spec.ts',
  // The relay's backpressure rides on Node's fetch; Bun's fetch reads a body ahead of its reader.
  'src/main/bots/tool-relay/bot-tool-relay.spec.ts',
  // Electron main's undici Request ties its signal to the caller's by WeakRef; Bun's reuses it.
  'src/main/bots/tool-relay/bot-tool-relay-upstream.spec.ts',
  // Its Windows held-file case needs Node's no-sharing open, which Bun ignores.
  'src/main/filesystem/open-file-check.spec.ts',
  // The stand-in Relay cell pauses its sockets' TCP reads as the real cell does, which needs Node's net.
  'src/main/runtime/rpc/server/runtime-one-link-relay-fault.spec.ts',
  'src/main/runtime/rpc/server/runtime-one-link-stream-lifecycle.spec.ts',
  'src/main/runtime/rpc/server/runtime-one-link-relay-e2ee-fault.spec.ts',
  // Forks the plugin host entry over Node's advanced-serialization IPC, as Electron main does.
  'src/main/plugins/workers/plugin-host-entry.spec.ts',
  // A failed write must surface as Node's async stream 'error', as on Electron main's stdio.
  'src/renderer/src/components/terminal-pane/pty-transport/input/pty-input-write-queue.spec.ts',
  // Stubs Node's tcp_wrap binding to fail a dial at once; Bun has no process.binding('tcp_wrap').
  'src/main/host/pinned-address-fetch.spec.ts',
  // Node ws honors options.agent (matching Electron main and murcottd); Bun's built-in ws ignores agent.
  'src/shared/network/websocket/env-proxy-websocket-agent.spec.ts',
  // Node https.request honors custom Agent.createConnection and tls.setDefaultCACertificates (matching murcottd); Bun's does not.
  'src/main/network/node-env-proxy-fetch.spec.ts',
  'src/main/network/node-env-proxy-fetch.performance.spec.ts',
  // Electron main's spawn finds a bare name in the cwd through an empty PATH entry; Bun's skips it.
  'src/main/agent-launch/preflight/agent-cli-version-probe.spec.ts',
  // Exercises the packaged Node transport and a blocked Node fs stream close.
  'src/main/managed-server/install/murcottd-local-host-transport.spec.ts',
  'src/main/managed-server/install/murcottd-local-install.spec.ts',
  'src/main/managed-server/install/murcottd-local-install-reservation.spec.ts',
  'src/cli/**/*.spec.ts',
  'src/main/persistence/**/*.spec.ts',
  'src/main/persistence*.spec.ts',
  'src/main/sqlite/**/*.spec.ts',
  'src/main/murcott-profiles/**/*.spec.ts',
  'src/main/managed-data-accounts/**/*.spec.ts',
  'src/**/*.node-pty.spec.ts',
  'src/**/node-pty-*.spec.ts',
  'src/**/*.live-shell.spec.ts',
  'src/**/*real-pty*.spec.ts',
  'src/**/*-native.spec.ts',
  // Paused source-control views assert WeakRef release under V8's exposed GC.
  'src/renderer/src/components/right-sidebar/source-control/panel/worktree-scope.spec.tsx',
  'src/**/*retention*.spec.ts',
  'src/**/*lifetime*.spec.ts',
  'src/**/*memory*.spec.ts',
  'src/**/*allocation*.spec.ts',
  'src/**/*expiry*.spec.ts',
  'src/main/git/worktrees/removal/worktree-removal-real-git.spec.ts',
  'src/main/foreign-sqlite-readers/**/*.spec.ts',
  'src/main/browser/*cookie*.spec.ts',
  'src/main/browser/cookies/*cookie*.spec.ts',
  'src/main/browser/cookies/client-route/*cookie*.spec.ts',
  'src/main/browser/cookies/chromium/chromium-cookie-snapshot.spec.ts',
  'src/shared/workspace-session/workspace-session-salvage.spec.ts',
  'src/main/native-chat/paste-files/native-chat-paste-files.spec.ts',
  'src/main/native-chat/agent-session-journal/**/*.spec.ts',
  'src/main/runtime/rpc/methods/structured-sessions/attachments/structured-agent-session-visual.spec.ts',
  // Bun on macOS fails its read-only directory case with ENOTEMPTY; Node passes it.
  ...(process.platform === 'darwin'
    ? ['config/scripts/worktree-storage/reclaim-worktree-generated-files.spec.mjs']
    : []),
  // Bun on Windows turns `file:////host/share` into `\host\share`; Electron main's Node rejects it.
  ...(process.platform === 'win32'
    ? ['src/main/ipc/filesystem/access/local-file-access-resolution-network-path.spec.ts']
    : [])
]

/** `filters` limits the SQLite import scan to the tests a filtered CLI run can select. */
export function getNodeRuntimeInclude({ filters } = {}) {
  return [...NODE_RUNTIME_INCLUDE, ...findSqliteRuntimeTests({ filters })]
}
