import {
  compareAppVersions,
  isValidAppVersion
} from '../../../shared/app-lifecycle/identity/app-version'
import type { MurcottdManagedPastLiveTerminals } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import type { MurcottdActivationRecord } from '../activation/murcottd-activation-record'
import type { MurcottdUpdateForce } from '../activation/murcottd-update-plan'
import {
  refuseMurcottdHostDowngrade,
  type MurcottdHostVersionRefusal
} from '../activation/murcottd-host-version-admission'

export type ManagedMurcottdAutoUpdateSkip =
  | 'current'
  | 'no-template'
  | 'rolled-back'
  | 'failed-before'
  | 'migrating'
  | MurcottdHostVersionRefusal

/** Connect honors all skips; Update retries local failures/rollbacks; Force also lifts version skips. */
export type MurcottdUpdateIntent = 'connect' | 'update' | 'force'

export type ManagedMurcottdAutoUpdatePlan =
  | { action: 'update' }
  | { action: 'skip'; reason: ManagedMurcottdAutoUpdateSkip }

export function planManagedMurcottdAutoUpdate(input: {
  record: MurcottdActivationRecord
  candidateVersion: string | null
  appVersion: string
  failedBefore: boolean
}): ManagedMurcottdAutoUpdatePlan {
  const { record, candidateVersion } = input
  if (!candidateVersion) {
    return { action: 'skip', reason: 'no-template' }
  }
  if (record.active === candidateVersion) {
    return { action: 'skip', reason: 'current' }
  }
  if (record.rolledBackFrom === candidateVersion) {
    return { action: 'skip', reason: 'rolled-back' }
  }
  const refusal = refuseMurcottdHostDowngrade(record, candidateVersion, input.appVersion)
  if (refusal) {
    return { action: 'skip', reason: refusal }
  }
  // A stopped host has no serving fallback; retry even after a prior failed attempt.
  if (record.active === null && record.previous !== null) {
    return { action: 'update' }
  }
  return input.failedBefore ? { action: 'skip', reason: 'failed-before' } : { action: 'update' }
}

export function planMurcottdUpdateForIntent(
  intent: MurcottdUpdateIntent,
  input: Parameters<typeof planManagedMurcottdAutoUpdate>[0]
): ManagedMurcottdAutoUpdatePlan {
  if (intent === 'force') {
    return { action: 'update' }
  }
  if (intent === 'connect') {
    return planManagedMurcottdAutoUpdate(input)
  }
  const { rolledBackFrom: _retried, ...record } = input.record
  return planManagedMurcottdAutoUpdate({ ...input, record, failedBefore: false })
}

/** Full force over an uncounted census ends terminals murcottd runs itself, so it needs a confirmation, never a bare force. */
export function managedMurcottdUpdateForce(input: {
  force?: boolean
  pastLiveTerminals?: MurcottdManagedPastLiveTerminals
  /** The caller confirmed terminals murcottd runs itself end, as CLI `--force --yes` does. */
  endInProcessTerminals?: boolean
}): MurcottdUpdateForce | undefined {
  if (input.pastLiveTerminals) {
    return input.pastLiveTerminals.uncounted ? true : 'live-terminals'
  }
  if (!input.force) {
    return input.force
  }
  return input.endInProcessTerminals === true ? true : 'live-terminals'
}

export function admitMurcottdRecordForIntent(
  intent: MurcottdUpdateIntent,
  appVersion: string
): (record: MurcottdActivationRecord, candidateVersion: string) => string | null {
  return (record, candidateVersion) =>
    murcottdUpdateSkipRefusal(
      planMurcottdUpdateForIntent(intent, {
        record,
        candidateVersion,
        appVersion,
        failedBefore: false
      }),
      record,
      candidateVersion,
      appVersion
    )
}

export function murcottdUpdateSkipRefusal(
  plan: ManagedMurcottdAutoUpdatePlan,
  record: MurcottdActivationRecord,
  candidateVersion: string,
  appVersion: string
): string | null {
  if (plan.action !== 'skip' || plan.reason === 'current') {
    return null
  }
  return plan.reason === 'rolled-back'
    ? `This host's server rolled back from ${candidateVersion}, so a connect does not activate ` +
        'it again; choose Update or Force to retry it.'
    : `Murcott ${record.activeAppVersion} last ran this host's server, newer than this ` +
        `Murcott (${appVersion}). Update Murcott to start it.`
}

/** Content hashes cannot order updates: compare Murcott versions, or for legacy hosts offer only this desktop's previously deferred build. */
export function availableManagedMurcottdUpdate(input: {
  record: MurcottdActivationRecord
  candidateVersion: string | null
  appVersion: string
  /** The build this desktop's last Update or connect deferred on this host. */
  deferredCandidateVersion: string | null
}): string | null {
  const { record, candidateVersion, appVersion } = input
  const hostAppVersion = record.activeAppVersion
  if (!candidateVersion || record.active === null || !isValidAppVersion(appVersion)) {
    return null
  }
  const ordered = hostAppVersion
    ? isValidAppVersion(hostAppVersion) && compareAppVersions(appVersion, hostAppVersion) >= 0
    : input.deferredCandidateVersion === candidateVersion
  if (!ordered) {
    return null
  }
  // Connect rules: a build the user rolled back from is not advertised again.
  const plan = planManagedMurcottdAutoUpdate({
    record,
    candidateVersion,
    appVersion,
    failedBefore: false
  })
  return plan.action === 'update' ? candidateVersion : null
}

/** Update anyway was confirmed over one incumbent build; a build activated since then voids it. */
export function admitConfirmedIncumbent(
  admit: (record: MurcottdActivationRecord, candidateVersion: string) => string | null,
  incumbentVersion: string | null
): (record: MurcottdActivationRecord, candidateVersion: string) => string | null {
  return (record, candidateVersion) =>
    record.active !== incumbentVersion
      ? "This host's server changed since the update was confirmed. Review it and update again."
      : admit(record, candidateVersion)
}
