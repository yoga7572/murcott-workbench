/** Release conversion setups stranded before staging by refused SSH forwarding. Stop any activated slot, unregister, then use undeployed-fence release; source rows remain intact for retry. */
import { listEnvironments } from '../../../../shared/remote-runtime/host-store/runtime-environment-store'
import { removeManagedMurcottdEnvironment } from '../../../../shared/remote-runtime/host-store/runtime-environment-managed-murcottd-store'
import { findMurcottdMigrationSourceCutoverForTarget } from '../../../persistence/migrating-murcottd-catalog/cutover-journals/murcottd-migration-cutover-journal'
import { releaseUndeployedMigrationFence } from '../../../ssh/migration-source/murcottd-migration-source-fence'
import { closeMurcottdManagedTunnel } from '../../lifecycle/murcottd-managed-tunnel'
import type { SshTargetMurcottdClaims } from '../../../ssh/targets/ssh-target-murcottd-claims'
import { withMurcottdActivationLock } from '../../activation/murcottd-activation-lock'
import { withDeactivatedVersionCommitted } from '../../activation/murcottd-activation-record'
import {
  readMurcottdActivationRecord,
  writeMurcottdActivationRecord
} from '../../activation/murcottd-activation-record-store'
import { managedMurcottdSlot } from '../../lifecycle/murcottd-managed-runtime-context'
import { resolveMurcottdRemoteContext } from '../../install/murcottd-remote-context'
import { murcottdStopFreedTheHost } from '../../install/murcottd-remote-process-control'
import { murcottdSlotDir, stopMurcottdSlot } from '../../activation/murcottd-recovery-slot'

import {
  getSshConnectionManager,
  getSshTargetRegistryStore
} from '../../../ssh/targets/ssh-target-registry'
import { errorMessage } from '../../../../shared/errors/error-message'

export async function releaseUnreachableMurcottdSetup(args: {
  userDataPath: string
  claims: SshTargetMurcottdClaims
  targetId: string
  signal?: AbortSignal
}): Promise<void> {
  const cutover = findMurcottdMigrationSourceCutoverForTarget(args.userDataPath, args.targetId)
  // Staged/committed destinations require their own evidence before release.
  if (cutover?.phase !== 'source-fenced') {
    return
  }
  const environmentId = cutover.destinationEnvironmentId
  await closeMurcottdManagedTunnel(environmentId).catch(() => undefined)
  await stopStrandedMurcottd(args.targetId, args.signal).catch((error: unknown) => {
    console.warn(`[murcottd] Could not stop the unreachable setup's server: ${errorMessage(error)}`)
  })
  const isRegistered = async (id: string): Promise<boolean> =>
    (await listEnvironments(args.userDataPath)).some((entry) => entry.id === id)
  // Unregister first so an interrupted release leaves a recoverable undeployed fence.
  if (await isRegistered(environmentId)) {
    await removeManagedMurcottdEnvironment(args.userDataPath, environmentId)
  }
  await releaseUndeployedMigrationFence({
    userDataPath: args.userDataPath,
    claims: args.claims,
    targetId: args.targetId,
    isDestinationRegistered: isRegistered,
    signal: args.signal
  })
}

/** Clear active only after proven slot exit; daemon terminals may outlive it. */
async function stopStrandedMurcottd(targetId: string, signal?: AbortSignal): Promise<void> {
  const target = getSshTargetRegistryStore()?.getTarget(targetId)
  const connectionManager = getSshConnectionManager()
  if (!target || !connectionManager) {
    return
  }
  const context = await resolveMurcottdRemoteContext(
    target,
    await connectionManager.connect(target),
    signal
  )
  if (!context.activationRecord.active) {
    return
  }
  // Port is irrelevant because this recovery never launches a slot.
  const slot = managedMurcottdSlot(context, 0, signal)
  await withMurcottdActivationLock(
    slot,
    async () => {
      const record = await readMurcottdActivationRecord(slot)
      if (!record.active) {
        return
      }
      const stopped = await stopMurcottdSlot(slot, murcottdSlotDir(slot, record.active), false)
      if (murcottdStopFreedTheHost(stopped)) {
        await writeMurcottdActivationRecord(slot, withDeactivatedVersionCommitted(record))
      }
    },
    () => undefined
  )
}
