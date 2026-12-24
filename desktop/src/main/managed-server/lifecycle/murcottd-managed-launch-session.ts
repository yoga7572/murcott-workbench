import type { MurcottdManagedRestartResult } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import {
  murcottdLaunchSshSessionProbeCommand,
  parseMurcottdLaunchSshSession,
  recordsMurcottdLaunchSshSession,
  type MurcottdLaunchSshSession
} from '../install/murcottd-launch-ssh-session'
import { withManagedMurcottdLifecycle } from './murcottd-managed-lifecycle'
import {
  managedMurcottdInstallDir,
  managedMurcottdSlot,
  requireManagedMurcottdEnvironment,
  requireManagedMurcottdInfrastructure,
  resolveLinkedMurcottdContext
} from './murcottd-managed-runtime-context'
import { resolveMurcottdRemoteContext } from '../install/murcottd-remote-context'

import { rebuildMurcottdManagedTunnel } from './murcottd-managed-tunnel'
import { wakeStoppedManagedMurcottd } from './murcottd-managed-wake'
import { murcottdSlotDir } from '../activation/murcottd-recovery-slot'
import { execMurcottdRemote } from '../install/murcottd-remote-runtime-control'
import { collectManagedTerminalCensus } from './murcottd-terminal-census-client'
import { updateTerminalCounts } from '../activation/murcottd-fenced-stop'
import { stopIdleMurcottdForRestart } from './murcottd-idle-restart-stop'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'

export async function readManagedMurcottdLaunchSshSession(
  userDataPath: string,
  environmentId: string
): Promise<MurcottdLaunchSshSession> {
  const { deployment } = await requireManagedMurcottdEnvironment(userDataPath, environmentId)
  const { connectionManager, targetStore } = requireManagedMurcottdInfrastructure()
  const target = targetStore.getTarget(deployment.sshTargetId)
  // Background checks must not reconnect hosts the user left.
  const connection =
    target && connectionManager.getState(target.id)?.status === 'connected'
      ? (connectionManager.getConnection(target.id) ?? null)
      : null
  if (!target || !connection) {
    return 'unverifiable'
  }
  const context = await resolveMurcottdRemoteContext(target, connection)
  if (!recordsMurcottdLaunchSshSession(context.host)) {
    return 'not-applicable'
  }
  const active = context.activationRecord.active
  if (!active) {
    return 'not-recorded'
  }
  return parseMurcottdLaunchSshSession(
    await execMurcottdRemote(
      { conn: context.connection, host: context.host },
      murcottdLaunchSshSessionProbeCommand(
        context.host,
        managedMurcottdInstallDir(context, active),
        context.userDataDir
      )
    )
  )
}

/** Restart only without terminals: surviving daemons retain the old SSH-session attribution. */
export async function restartManagedMurcottdEnvironment(
  userDataPath: string,
  selector: string
): Promise<MurcottdManagedRestartResult> {
  return await withManagedMurcottdLifecycle(
    userDataPath,
    selector,
    async ({ environment, deployment }) => {
      const context = await resolveLinkedMurcottdContext(environment, deployment)
      if (!context.activationRecord.active) {
        const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
        return {
          outcome: 'not-restarted',
          reason: translate(
            'settings.recoverServer.errors.noActivatedServer',
            'This host has no activated Murcott server.'
          )
        }
      }
      const counts = updateTerminalCounts((options) =>
        collectManagedTerminalCensus(
          userDataPath,
          environment,
          context.activationRecord,
          undefined,
          options
        )
      )
      // Reject live terminals before waiting for the host lock.
      const census = await counts.countFirst()
      if (census.liveSessions !== 0) {
        return {
          outcome: 'terminals-running',
          liveSessions: census.liveSessions,
          liveRelays: census.liveRelays
        }
      }
      const slot = managedMurcottdSlot(context, deployment.remotePort)
      const stopped = await stopIdleMurcottdForRestart(slot, counts)
      if (stopped.state === 'terminals-running') {
        return {
          outcome: 'terminals-running',
          liveSessions: stopped.liveSessions,
          liveRelays: stopped.liveRelays
        }
      }
      if (stopped.state === 'kept') {
        return { outcome: 'not-restarted', reason: stopped.reason }
      }
      // Wake even when daemon retirement failed: the stopped server cannot serve clients.
      const wake = await wakeStoppedManagedMurcottd(slot)
      if (wake.outcome !== 'started' && wake.outcome !== 'serving') {
        const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
        return {
          outcome: 'not-restarted',
          reason:
            wake.outcome === 'recovery-refused'
              ? wake.reason
              : translate(
                  'settings.recoverServer.errors.stoppedButDidNotStart',
                  'This host’s Murcott server stopped but did not start again ({{outcome}}); reconnect to start it.',
                  { outcome: wake.outcome }
                )
        }
      }
      // Restart may bind a different port than the existing forward.
      await rebuildMurcottdManagedTunnel(userDataPath, environment.id)
      const dir = murcottdSlotDir(slot, stopped.version)
      if (stopped.state === 'daemon-kept') {
        // A retained daemon keeps old attribution, so preserve the warning.
        return { outcome: 'not-restarted', reason: stopped.reason }
      }
      const session = parseMurcottdLaunchSshSession(
        await execMurcottdRemote(
          slot,
          murcottdLaunchSshSessionProbeCommand(slot.host, dir, slot.userDataDir)
        )
      )
      if (session === 'exited') {
        const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
        return {
          outcome: 'not-restarted',
          reason: translate(
            'settings.recoverServer.errors.restartedEndedSshSession',
            'This host’s Murcott server restarted, but its terminals still belong to an SSH session that has ended: its terminal daemon was still running, or this connection opens a new SSH session for each command. Turn on SSH connection reuse for this host if it is off, then restart again.'
          )
        }
      }
      return { outcome: 'restarted', environmentId: environment.id }
    }
  )
}
