// Let the active slot gather lock evidence and apply nonce-pinned confirmation; clients only relay it.
import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  MURCOTTD_RECLAIM_STALE_LOCK_FLAG,
  MURCOTTD_STALE_LOCK_DATA_ROOT_FLAG,
  MURCOTTD_STALE_LOCK_EXPECT_NONCE_FLAG
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-stale-lock-reclaim'
import type {
  MurcottdManagedStaleLockReclaimRequest,
  MurcottdManagedStaleLockReclaimResult
} from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-managed-runtime'
import {
  MURCOTTD_LAUNCHER_FILENAME,
  MURCOTTD_SERVER_ENTRY_FILENAME
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { withMurcottdActivationLock } from '../activation/murcottd-activation-lock'
import { readMurcottdActivationRecord } from '../activation/murcottd-activation-record-store'
import {
  followLaunchedServerPort,
  withManagedMurcottdLifecycle
} from './murcottd-managed-lifecycle'
import {
  managedMurcottdSlot,
  resolveLinkedMurcottdContext
} from './murcottd-managed-runtime-context'
import { selectMurcottdSlotRuntimeCommand } from '../install/murcottd-remote-runtime'
import { execMurcottdRemote } from '../install/murcottd-remote-runtime-control'
import { murcottdSlotDir, type MurcottdSlotOptions } from '../activation/murcottd-recovery-slot'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'
import { isSshCommandExitError } from '../../ssh/remote-exec/remote-exec-command'
import { wakeStoppedManagedMurcottd } from './murcottd-managed-wake'
import { MURCOTTD_LOCK_FILE_NAME } from '../../murcottd/instance-lock/murcottd-instance-lock'
import { errorMessage } from '../../../shared/errors/error-message'
import { translateMain } from '../../i18n/main-i18n'

const ReclaimStatusSchema = lazyZodSchema(() =>
  z.enum(['none', 'eligible', 'refused', 'reclaimed'])
)

// Unknown newer statuses map to no-answer rather than failing reply parsing.
const ReclaimAnswerSchema = lazyZodSchema(() =>
  z.object({
    status: z.string(),
    lockPath: z.string(),
    message: z.string(),
    evidence: z
      .object({
        pid: z.number(),
        host: z.string(),
        bootId: z.string(),
        currentBootId: z.string(),
        ageMinutes: z.number(),
        nonce: z.string().optional()
      })
      .optional()
  })
)

const RECLAIM_UNSUPPORTED_SENTINEL = 'MURCOTT_STALE_LOCK_RECLAIM_UNSUPPORTED'
const RECLAIM_UNPINNED_SENTINEL = 'MURCOTT_STALE_LOCK_RECLAIM_UNPINNED'

type ReclaimAnswer = Omit<z.infer<typeof ReclaimAnswerSchema>, 'status'> & {
  status: z.infer<typeof ReclaimStatusSchema>
}

type SlotReclaim =
  | { status: 'answered'; answer: ReclaimAnswer }
  /** Slots without nonce pinning require manual reclamation. */
  | { status: 'unsupported' | 'unpinned' | 'no-answer' | 'busy'; message: string }

export async function runManagedMurcottdStaleLockReclaim(
  userDataPath: string,
  selector: string,
  request: MurcottdManagedStaleLockReclaimRequest
): Promise<MurcottdManagedStaleLockReclaimResult> {
  return await withManagedMurcottdLifecycle(
    userDataPath,
    selector,
    async ({ environment, deployment }) => {
      const context = await resolveLinkedMurcottdContext(environment, deployment)
      if (context.host.os !== 'linux') {
        return unsupported(
          translateMain(
            'settings.recoverServer.errors.noStaleLockRecovery',
            'This host’s Murcott server has no stale-lock recovery.'
          )
        )
      }
      const slot = managedMurcottdSlot(context, deployment.remotePort)
      // Serialize reclamation with launch so wake cannot race lock removal.
      const ran = await withMurcottdActivationLock(
        slot,
        () => runOnActiveSlot(slot, request),
        (): SlotReclaim => ({
          status: 'busy',
          message: translateMain(
            'settings.recoverServer.errors.busy',
            'An update, rollback or recovery holds this host; try again when it finishes.'
          )
        })
      )
      if (ran.status === 'unsupported') {
        const lockPath = joinRemotePath(slot.host, slot.userDataDir, MURCOTTD_LOCK_FILE_NAME)
        return { status: 'unsupported', message: ran.message, lockPath }
      }
      if (ran.status === 'unpinned') {
        return { status: 'unsupported', message: ran.message, reclaimWithoutPin: true }
      }
      if (ran.status !== 'answered') {
        return { status: ran.status, message: ran.message }
      }
      const { answer } = ran
      if (answer.status !== 'reclaimed') {
        return { ...answer, status: answer.status }
      }
      const reclaimed = {
        status: 'reclaimed',
        environmentId: environment.id,
        message: answer.message,
        lockPath: answer.lockPath,
        ...(answer.evidence ? { evidence: answer.evidence } : {})
      } as const
      const notRestarted = await restartAfterReclaim(userDataPath, environment.id, slot)
      return notRestarted ? { ...reclaimed, notRestarted } : reclaimed
    }
  )
}

/** Preserve successful reclamation even if restart fails; return the restart warning. */
async function restartAfterReclaim(
  userDataPath: string,
  environmentId: string,
  slot: MurcottdSlotOptions
): Promise<string | null> {
  try {
    const wake = await wakeStoppedManagedMurcottd(slot)
    if (wake.outcome !== 'started' && wake.outcome !== 'serving') {
      return wake.outcome === 'recovery-refused'
        ? wake.reason
        : translateMain(
            'settings.recoverServer.errors.clearedButDidNotStartOutcome',
            'The lock was cleared, but this host’s Murcott server did not start ({{outcome}}); reconnect to start it.',
            { outcome: wake.outcome }
          )
    }
    await followLaunchedServerPort(userDataPath, environmentId)
    return null
  } catch (error) {
    // Still return a result so callers can reconnect and clear stale notes.
    return translateMain(
      'settings.recoverServer.errors.clearedButDidNotStartDetail',
      'The lock was cleared, but this host’s Murcott server did not start: {{detail}}',
      { detail: errorMessage(error) }
    )
  }
}

async function runOnActiveSlot(
  slot: MurcottdSlotOptions,
  request: MurcottdManagedStaleLockReclaimRequest
): Promise<SlotReclaim> {
  // Another client may change the active slot while this one waits for the lock.
  const active = (await readMurcottdActivationRecord(slot)).active
  if (!active) {
    return {
      status: 'unsupported',
      message: translateMain(
        'settings.recoverServer.errors.noActivatedServer',
        'This host has no activated Murcott server.'
      )
    }
  }
  const slotDir = murcottdSlotDir(slot, active)
  const standalone = joinRemotePath(slot.host, slotDir, 'murcottd')
  const entry = joinRemotePath(slot.host, slotDir, MURCOTTD_LAUNCHER_FILENAME)
  const bundle = joinRemotePath(slot.host, slotDir, MURCOTTD_SERVER_ENTRY_FILENAME)
  const confirm = request.yes
    ? ` ${MURCOTTD_STALE_LOCK_EXPECT_NONCE_FLAG} ${quotePosixShell(request.expectNonce)} --yes`
    : ''
  // Check support first: old slots might start serving or reclaim an unapproved replacement lock.
  const command =
    `if [ -x ${quotePosixShell(standalone)} ]; then ` +
    `unset BUN_BE_BUN BUN_OPTIONS; ` +
    `${quotePosixShell(standalone)} ${MURCOTTD_RECLAIM_STALE_LOCK_FLAG} ` +
    `${MURCOTTD_STALE_LOCK_DATA_ROOT_FLAG} ${quotePosixShell(slot.userDataDir)} --json${confirm}; ` +
    `elif grep -qF -- ${quotePosixShell(MURCOTTD_STALE_LOCK_EXPECT_NONCE_FLAG)} ${quotePosixShell(bundle)} 2>/dev/null; then ` +
    `${selectMurcottdSlotRuntimeCommand(slot.host, slotDir, '')} && ` +
    `"$murcottd_runtime" ${quotePosixShell(entry)} ${MURCOTTD_RECLAIM_STALE_LOCK_FLAG} ` +
    `${MURCOTTD_STALE_LOCK_DATA_ROOT_FLAG} ${quotePosixShell(slot.userDataDir)} --json${confirm}; ` +
    `elif grep -qF -- ${quotePosixShell(MURCOTTD_RECLAIM_STALE_LOCK_FLAG)} ${quotePosixShell(bundle)} 2>/dev/null; then ` +
    `echo ${RECLAIM_UNPINNED_SENTINEL}; else echo ${RECLAIM_UNSUPPORTED_SENTINEL}; fi`
  let output: string
  try {
    output = await execMurcottdRemote(slot, command)
  } catch (error) {
    // Non-reclaimed outcomes exit nonzero but still print structured replies.
    if (!isSshCommandExitError(error)) {
      throw error
    }
    output = error.stdout
  }
  const lines = output.split('\n').map((line) => line.trim())
  if (lines.includes(RECLAIM_UNSUPPORTED_SENTINEL)) {
    return unsupported(
      translateMain(
        'settings.recoverServer.errors.predatesRecovery',
        'This host’s Murcott server predates the stale-lock recovery.'
      )
    )
  }
  if (lines.includes(RECLAIM_UNPINNED_SENTINEL)) {
    return {
      status: 'unpinned',
      message: translateMain(
        'settings.recoverServer.errors.serverTooOld',
        'This host’s Murcott server is too old for Murcott to clear the lock from here.'
      )
    }
  }
  const answer = parseReclaimAnswer(output)
  return answer
    ? { status: 'answered', answer }
    : {
        status: 'no-answer',
        message: translateMain(
          'settings.recoverServer.errors.unreadableAnswer',
          'This host’s Murcott server gave no answer Murcott understands to the stale-lock check.'
        )
      }
}

function parseReclaimAnswer(output: string): ReclaimAnswer | null {
  const line = output
    .trim()
    .split('\n')
    .findLast((candidate) => candidate.trim().startsWith('{'))
  if (!line) {
    return null
  }
  try {
    const parsed = ReclaimAnswerSchema.safeParse(JSON.parse(line))
    const status = ReclaimStatusSchema.safeParse(parsed.data?.status)
    return parsed.success && status.success ? { ...parsed.data, status: status.data } : null
  } catch {
    return null
  }
}

function unsupported(message: string): { status: 'unsupported'; message: string } {
  return { status: 'unsupported', message }
}
