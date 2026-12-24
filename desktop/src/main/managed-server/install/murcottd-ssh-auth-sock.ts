// Runtime refresh and deferred takeover coordination for the stable managed-murcottd SSH_AUTH_SOCK symlink (#47388).
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import type { RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { execCommand, isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { isSshMurcottdHostTarget, type MurcottdHostTransport } from './murcottd-host-transport'
import {
  MURCOTTD_LAUNCH_BLOCKED_MARKER,
  MURCOTTD_LAUNCH_REUSED_MARKER,
  MURCOTTD_LAUNCH_SPAWNED_MARKER
} from './murcottd-remote-pid-marker'
import {
  allocMurcottdSshAuthOwnerSeq,
  MURCOTT_SSH_AUTH_SOCK_DEFERRED_MARKER,
  MURCOTT_SSH_AUTH_SOCK_NEEDS_REFRESH_MARKER,
  MURCOTT_SSH_AUTH_SOCK_UNAVAILABLE_MARKER,
  murcottdPrepareLaunchSshAuthSockCommand,
  murcottdRefreshSshAuthSockCommand,
  murcottdSshAuthOwnerId,
  parsePreparedLaunchSshAuthSock,
  type PreparedLaunchSshAuthSock
} from './murcottd-ssh-auth-sock-command'

export * from './murcottd-ssh-auth-sock-command'

const REFRESH_TIMEOUT_MS = 10_000
const MAX_UNFENCED_INITIAL_ERROR_RETRIES = 2
const DEFERRED_TAKEOVER_DELAYS_MS = [5_000, 10_000, 20_000, 30_000] as const

const deferredTakeoverByConnection = new WeakMap<
  MurcottdHostTransport,
  { token: number; cancel: () => void }
>()
let nextDeferredTakeoverToken = 0

type RefreshSshAuthSockContext = {
  connection: MurcottdHostTransport
  host: RemoteHostPlatform
  userDataDir: string
  signal?: AbortSignal
  retryDelayMs?: readonly number[]
}

function isConnectionActiveForGeneration(
  connection: MurcottdHostTransport,
  generation: number,
  signal?: AbortSignal
): boolean {
  if (signal?.aborted || connection.isDisposed?.() === true) {
    return false
  }
  if (connection.getConnectGeneration() !== generation) {
    return false
  }
  if (connection.hasPersistentAgentForwarding?.() !== true) {
    return false
  }
  const status = connection.getState?.().status
  return status === undefined || status === 'connected'
}

function parseFencedIncarnation(output: string, marker: string): string | null {
  const match = output.match(new RegExp(`${marker}:((?:[0-9a-f]{8}|base):(?:[0-9a-f]{8}|0))\\b`))
  return match?.[1] ?? null
}

function scheduleDeferredSshAuthTakeover(
  context: RefreshSshAuthSockContext,
  generation: number,
  attempt: number,
  token: number,
  expectedIncarnation?: string,
  unavailableStreak = 0
): void {
  const current = deferredTakeoverByConnection.get(context.connection)
  if (current?.token !== token) {
    return
  }
  current.cancel()
  if (!isConnectionActiveForGeneration(context.connection, generation, context.signal)) {
    deferredTakeoverByConnection.delete(context.connection)
    return
  }
  const delays = context.retryDelayMs ?? DEFERRED_TAKEOVER_DELAYS_MS
  const delayMs = delays[Math.min(attempt, delays.length - 1)]
  let cancelled = false
  let timer: ReturnType<typeof setTimeout> | null = null
  const onAbort = (): void => cancel()
  const cancel = (): void => {
    if (cancelled) {
      return
    }
    cancelled = true
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
    context.signal?.removeEventListener('abort', onAbort)
  }
  deferredTakeoverByConnection.set(context.connection, { token, cancel })
  context.signal?.addEventListener('abort', onAbort, { once: true })
  timer = setTimeout(() => {
    timer = null
    if (cancelled || deferredTakeoverByConnection.get(context.connection)?.token !== token) {
      return
    }
    context.signal?.removeEventListener('abort', onAbort)
    if (!isConnectionActiveForGeneration(context.connection, generation, context.signal)) {
      deferredTakeoverByConnection.delete(context.connection)
      return
    }
    void refreshManagedMurcottdSshAuthSockInternal(
      context,
      attempt + 1,
      token,
      expectedIncarnation,
      unavailableStreak
    )
  }, delayMs)
  timer.unref?.()
}

async function refreshManagedMurcottdSshAuthSockInternal(
  context: RefreshSshAuthSockContext,
  attempt: number,
  token: number,
  expectedIncarnation?: string,
  unavailableStreak = 0
): Promise<void> {
  if (context.connection.hasPersistentAgentForwarding?.() !== true) {
    return
  }
  const generation = context.connection.getConnectGeneration()
  const ownerId = murcottdSshAuthOwnerId(context.connection.getTarget?.()?.id)
  const command = murcottdRefreshSshAuthSockCommand(context.host, context.userDataDir, {
    ownerId,
    expectedIncarnation
  })
  if (!command) {
    return
  }
  try {
    const output = await execCommand(context.connection, command, {
      wrapCommand: context.host.commandDialect !== 'powershell',
      timeoutMs: REFRESH_TIMEOUT_MS,
      signal: context.signal
    })
    if (deferredTakeoverByConnection.get(context.connection)?.token !== token) {
      return
    }
    const deferredIncarnation = parseFencedIncarnation(
      output,
      MURCOTT_SSH_AUTH_SOCK_DEFERRED_MARKER
    )
    const unavailableIncarnation = parseFencedIncarnation(
      output,
      MURCOTT_SSH_AUTH_SOCK_UNAVAILABLE_MARKER
    )
    const nextUnavailableStreak = deferredIncarnation ? 0 : unavailableStreak + 1
    const retryIncarnation =
      deferredIncarnation ??
      (unavailableIncarnation && unavailableStreak < MAX_UNFENCED_INITIAL_ERROR_RETRIES
        ? unavailableIncarnation
        : null)
    if (
      retryIncarnation &&
      isConnectionActiveForGeneration(context.connection, generation, context.signal)
    ) {
      scheduleDeferredSshAuthTakeover(
        context,
        generation,
        attempt,
        token,
        retryIncarnation,
        nextUnavailableStreak
      )
    } else {
      deferredTakeoverByConnection.get(context.connection)?.cancel()
      deferredTakeoverByConnection.delete(context.connection)
    }
  } catch (error) {
    console.warn('[ssh] Could not refresh remote SSH_AUTH_SOCK symlink:', error)
    if (
      ((expectedIncarnation !== undefined && unavailableStreak === 0) ||
        attempt < MAX_UNFENCED_INITIAL_ERROR_RETRIES) &&
      deferredTakeoverByConnection.get(context.connection)?.token === token &&
      isConnectionActiveForGeneration(context.connection, generation, context.signal)
    ) {
      scheduleDeferredSshAuthTakeover(
        context,
        generation,
        attempt,
        token,
        expectedIncarnation,
        unavailableStreak
      )
    }
  }
}

/** Prepares the stable SSH_AUTH_SOCK symlink out-of-band so murcottdLaunchCommand stays well within Windows' 32 KB limit. */
export async function prepareMurcottdLaunchSshAuth(
  target: { conn: MurcottdHostTransport; host: RemoteHostPlatform; signal?: AbortSignal },
  userDataDir: string
): Promise<{
  options: { preparedSshAuthSock?: PreparedLaunchSshAuthSock | null }
  handleLaunchError: (
    error: unknown,
    execTarget: { conn: MurcottdHostTransport; host: RemoteHostPlatform; signal?: AbortSignal }
  ) => Promise<void>
  handleDeferred: (
    outputLines: readonly string[],
    execTarget: { conn: MurcottdHostTransport; host: RemoteHostPlatform; signal?: AbortSignal },
    dataDir: string
  ) => Promise<void>
}> {
  const launchTarget = target.conn.getTarget?.()
  const stableSshAuthSock = Boolean(launchTarget && isSshMurcottdHostTarget(launchTarget))
  const persistentForwarding = target.conn.hasPersistentAgentForwarding?.() === true
  let preparedSshAuthSock: PreparedLaunchSshAuthSock | null = null
  // Skip preparation when persistent forwarding is disabled so non-forwarded SSH sessions keep SSH_AUTH_SOCK untouched (e.g., unset for shell-managed agents).
  if (stableSshAuthSock && persistentForwarding) {
    const ownerId = murcottdSshAuthOwnerId(launchTarget?.id)
    const ownerSeq = allocMurcottdSshAuthOwnerSeq()
    const command = murcottdPrepareLaunchSshAuthSockCommand(target.host, userDataDir, {
      ownerId,
      ownerSeq,
      persistentForwarding
    })
    if (command) {
      try {
        const output = await execCommand(target.conn, command, {
          wrapCommand: target.host.commandDialect !== 'powershell',
          timeoutMs: REFRESH_TIMEOUT_MS,
          signal: target.signal
        })
        preparedSshAuthSock = parsePreparedLaunchSshAuthSock(output, userDataDir)
      } catch (error) {
        console.warn('[ssh] Could not prepare stable remote SSH_AUTH_SOCK symlink:', error)
      }
    }
  }
  const cleanupUnpublishedCandidate = async (execTarget: {
    conn: MurcottdHostTransport
    host: RemoteHostPlatform
    signal?: AbortSignal
  }): Promise<void> => {
    if (!preparedSshAuthSock) {
      return
    }
    const scriptQ = quotePosixShell(preparedSshAuthSock.scriptPath)
    const sockQ = quotePosixShell(preparedSshAuthSock.sockPath)
    const rmCmd =
      preparedSshAuthSock.kind === 'iso'
        ? `rm -f ${sockQ} ${sockQ}.owner ${sockQ}.gen ${scriptQ} 2>/dev/null || :`
        : `rm -f ${scriptQ} 2>/dev/null || :`
    try {
      await execCommand(execTarget.conn, rmCmd, {
        wrapCommand: execTarget.host.commandDialect !== 'powershell',
        timeoutMs: REFRESH_TIMEOUT_MS,
        signal: execTarget.signal
      })
    } catch {
      // Best-effort cleanup of an unpublished candidate and sync script.
    }
  }
  return {
    options: { preparedSshAuthSock },
    handleLaunchError: async (error, execTarget) => {
      if (!isSshCommandExitError(error)) {
        return
      }
      const lines = error.stdout.split(/\r?\n/u).map((line) => line.trim())
      if (
        !lines.includes(MURCOTTD_LAUNCH_SPAWNED_MARKER) &&
        lines.includes(MURCOTTD_LAUNCH_BLOCKED_MARKER)
      ) {
        await cleanupUnpublishedCandidate(execTarget)
      }
    },
    handleDeferred: async (outputLines, execTarget, dataDir) => {
      if (!outputLines.includes(MURCOTTD_LAUNCH_SPAWNED_MARKER)) {
        await cleanupUnpublishedCandidate(execTarget)
      }
      if (
        stableSshAuthSock &&
        (outputLines.includes(MURCOTTD_LAUNCH_REUSED_MARKER) ||
          (outputLines.includes(MURCOTTD_LAUNCH_SPAWNED_MARKER) &&
            outputLines.includes(MURCOTT_SSH_AUTH_SOCK_NEEDS_REFRESH_MARKER)))
      ) {
        await refreshManagedMurcottdSshAuthSock({
          connection: execTarget.conn,
          host: execTarget.host,
          userDataDir: dataDir,
          signal: execTarget.signal
        })
      }
    }
  }
}

/** Refreshes the remote stable SSH_AUTH_SOCK symlink whenever a persistent SSH session connects or recovers. */
export async function refreshManagedMurcottdSshAuthSock(
  context: RefreshSshAuthSockContext
): Promise<void> {
  const token = ++nextDeferredTakeoverToken
  deferredTakeoverByConnection.get(context.connection)?.cancel()
  deferredTakeoverByConnection.set(context.connection, { token, cancel: () => {} })
  await refreshManagedMurcottdSshAuthSockInternal(context, 0, token)
}
