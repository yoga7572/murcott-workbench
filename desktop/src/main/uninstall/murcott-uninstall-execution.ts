import { withTimeoutResult } from '../../shared/concurrency/promise-timeout-fallback'
import {
  getMurcottUninstallStepStates,
  markMurcottUninstallStepFailed
} from '../../shared/uninstall/murcott-uninstall-steps'
import {
  MURCOTT_UNINSTALL_STEPS,
  type MurcottUninstallPlan,
  type MurcottUninstallStep
} from '../../shared/uninstall/murcott-uninstall-types'
import {
  areTerminalDaemonTargetsApproved,
  UnverifiedTerminalDaemonError
} from '../daemon/launch/local-terminal-daemon-stop'
import { acquireDeferredAdmissionFence } from '../daemon/providers/lifecycle/daemon-provider-lazy-fences'
import {
  cancelDeferredDaemonProviderInit,
  waitForDrainingDaemonInits
} from '../daemon/providers/lifecycle/daemon-provider-state'
import { translateMain } from '../i18n/main-i18n'
import { cancelAndDrainPendingLocalPtySpawns } from '../providers/local-pty/local-pty-spawn-state'
import {
  acquireHostUninstallValidationFence,
  drainHostLaunches,
  markHostUninstallFenced
} from '../startup/quit/host-shutdown-state'
import { terminalDaemonEntry } from './murcott-uninstall-background-processes'
import {
  buildMurcottUninstallPlan,
  runMurcottUninstallStep,
  type MurcottUninstallHost
} from './murcott-uninstall-cleanup'
import { murcottUninstallErrorText } from './murcott-uninstall-error-text'

const UNINSTALL_LAUNCH_DRAIN_MS = 10_000
const DAEMON_STILL_RUNNING = 'The terminal background process is still running.'

export type UninstallHost = MurcottUninstallHost & {
  listTerminalDaemonTargets: () => Promise<string[]>
}

export type UninstallPreview = { plan: MurcottUninstallPlan; targets: string[] }

export async function previewUninstall(
  host: UninstallHost,
  previous?: MurcottUninstallPlan
): Promise<UninstallPreview> {
  let targets: string[] = []
  let detail: string | null = null
  try {
    targets = await host.listTerminalDaemonTargets()
  } catch (error) {
    detail =
      error instanceof UnverifiedTerminalDaemonError
        ? translateMain(
            'settings.uninstall.detail.unverifiedDaemon',
            'Murcott could not verify the process ID. Stop the terminal background process manually.'
          )
        : murcottUninstallErrorText(error)
  }
  // Derive the warning and the shutdown approval from the same observation.
  const snapshot = {
    ...host,
    isTerminalDaemonLive: async () => targets.length > 0 || detail !== null
  }
  const plan = previous
    ? { ...previous, terminalDaemon: await terminalDaemonEntry(snapshot) }
    : await buildMurcottUninstallPlan(snapshot)
  if (detail !== null && plan.terminalDaemon) {
    plan.terminalDaemon = { ...plan.terminalDaemon, state: 'needs-user', detail }
  }
  return { plan, targets }
}

export type UninstallResult = { status: 'committed' | 'reconfirm'; preview: UninstallPreview }

/** Verification cannot stop a daemon or discard the identities approved before an inconclusive probe. */
export async function verifyUninstallDaemon(
  approved: UninstallPreview,
  host: UninstallHost
): Promise<UninstallResult> {
  const latest = await previewUninstall(host, approved.plan)
  if (!areTerminalDaemonTargetsApproved(latest.targets, approved.targets)) {
    return { status: 'reconfirm', preview: latest }
  }
  const { plan } = latest
  if (plan.terminalDaemon?.state === 'present') {
    plan.terminalDaemon =
      approved.plan.terminalDaemon?.state === 'error'
        ? approved.plan.terminalDaemon
        : {
            ...plan.terminalDaemon,
            state: 'error',
            detail: murcottUninstallErrorText(DAEMON_STILL_RUNNING)
          }
  }
  return { status: 'committed', preview: { ...approved, plan } }
}

// With no approved targets the stop can only release verified stopped launchd jobs.
async function cleanupStoppedMacJobs(
  plan: MurcottUninstallPlan,
  host: UninstallHost
): Promise<UninstallResult> {
  const preview = { plan, targets: [] }
  try {
    await host.stopTerminalDaemon()
    return { status: 'committed', preview }
  } catch (error) {
    const latest = await verifyUninstallDaemon(preview, host)
    latest.preview.plan.terminalDaemon ??= {
      location: 'launchd',
      state: 'error',
      detail: murcottUninstallErrorText(error)
    }
    return latest
  }
}

export async function prepareUninstallQuit(
  approved: UninstallPreview,
  host: UninstallHost
): Promise<UninstallResult> {
  const result = await verifyUninstallDaemon(approved, host)
  return host.platform === 'darwin' && !result.preview.plan.terminalDaemon
    ? cleanupStoppedMacJobs(result.preview.plan, host)
    : result
}

export async function runConfirmedTerminalStep(
  approved: UninstallPreview,
  host: UninstallHost
): Promise<UninstallResult> {
  const { plan } = approved
  if (plan.terminalDaemon?.state === 'needs-user') {
    return verifyUninstallDaemon(approved, host)
  }
  if (!plan.terminalDaemon || plan.terminalDaemon.state === 'removed') {
    if (await host.isTerminalDaemonLive().catch(() => true)) {
      return verifyUninstallDaemon(approved, host)
    }
    if (host.platform === 'darwin' && approved.targets.length === 0) {
      return cleanupStoppedMacJobs(plan, host)
    }
    return { status: 'committed', preview: approved }
  }
  if (plan.terminalDaemon.state === 'error') {
    const latest = await verifyUninstallDaemon(approved, host)
    if (
      latest.status === 'reconfirm' ||
      latest.preview.plan.terminalDaemon?.state === 'needs-user'
    ) {
      return latest
    }
  }
  const next = await runMurcottUninstallStep(plan, 'terminal-daemon', {
    ...host,
    stopTerminalDaemon: async () => {
      await host.stopTerminalDaemon()
      if (await host.isTerminalDaemonLive()) {
        throw new Error(DAEMON_STILL_RUNNING)
      }
    }
  })
  return { status: 'committed', preview: { ...approved, plan: next } }
}

async function fenceDeferredTerminalDaemon(): Promise<void> {
  markHostUninstallFenced()
  await cancelDeferredDaemonProviderInit('disconnect')
}

export async function commitMurcottUninstall(
  approved: UninstallPreview,
  host: UninstallHost,
  onProgress: (plan: MurcottUninstallPlan, step: MurcottUninstallStep) => void
): Promise<UninstallResult> {
  const releaseHostFence = acquireHostUninstallValidationFence()
  const releaseDeferredFence = acquireDeferredAdmissionFence()
  try {
    const drained = await withTimeoutResult(
      Promise.all([cancelAndDrainPendingLocalPtySpawns(), drainHostLaunches()]),
      UNINSTALL_LAUNCH_DRAIN_MS
    )
    if (!drained.ok || !(await waitForDrainingDaemonInits())) {
      throw new Error('Terminal startup is still stopping. Try again in a moment.')
    }
    let { plan } = approved
    const latest = await previewUninstall(host, plan)
    if (
      latest.plan.terminalDaemon?.state !== plan.terminalDaemon?.state ||
      latest.targets.length !== approved.targets.length ||
      !areTerminalDaemonTargetsApproved(latest.targets, approved.targets)
    ) {
      return { status: 'reconfirm', preview: latest }
    }

    await fenceDeferredTerminalDaemon()
    for (const step of MURCOTT_UNINSTALL_STEPS) {
      if (
        step === 'terminal-daemon' ||
        !getMurcottUninstallStepStates(plan, step).includes('present')
      ) {
        continue
      }
      onProgress(plan, step)
      try {
        plan = await runMurcottUninstallStep(plan, step, host)
      } catch (error) {
        console.error(`[uninstall] step ${step} failed:`, error)
        plan = markMurcottUninstallStepFailed(
          plan,
          { step },
          translateMain('settings.uninstall.stepFailed', 'Murcott could not finish this step.')
        )
      }
    }
    if (plan.terminalDaemon?.state === 'present') {
      onProgress(plan, 'terminal-daemon')
    }
    return await runConfirmedTerminalStep({ ...approved, plan }, host)
  } finally {
    releaseDeferredFence()
    releaseHostFence()
  }
}
