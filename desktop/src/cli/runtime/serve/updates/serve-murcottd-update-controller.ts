/**
 * A supervised standalone server's generations: which build boots and how a cutover it asked for is
 * settled.
 */
import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@murcott/process-host'
import type { ProcessSpec } from '@murcott/process-host/process-spec'
import {
  createLocalMurcottdHostTransport,
  getRemoteHostPlatform
} from '../../../../main/managed-server/murcottd-serve-update-runtime'
import { redactingSpawn, shouldRedactSupervisedStdout } from '../startup/serve-pairing-redaction'
import { serveSignalExitError } from '../startup/serve-signal-exit-diagnostic'
import { supervisedStopSignal } from '../supervision/serve-supervised-stop'
import { standbyDelayMs } from '../supervision/serve-supervisor-brake'
import {
  executeSupervisedMurcottdCutover,
  type RunningMurcottdCandidate
} from './serve-murcottd-activation'
import { stopServeChildAndWait } from './serve-murcottd-candidate-launch'
import type { ServeChildExit } from './serve-murcottd-pending-intent'
import { reexecSupervisorIntoSlot } from './serve-murcottd-slot-reexec'
import {
  selectSupervisedMurcottdBoot,
  type ResolvedActiveMurcottdSlot,
  type SupervisedMurcottdBootBlocked
} from './serve-murcottd-slot-selection'
import { readSupervisedMurcottdBase } from './serve-murcottd-supervised-base'
import { superviseForegroundServe } from './serve-update-supervisor'

export type SupervisedMurcottdOutcome =
  /** The exit is an ordinary one for the service loop to judge. */
  | 'none'
  | 'stop'
  /** Start the next generation now, without counting a failure. */
  | 'again'
  | 'activated'

export type SupervisedMurcottdUpdate = {
  /** Runs one server generation to its exit and settles the cutover it asked for, if any. */
  runGeneration: (appImageRelaunchTarget: string | null) => Promise<number>
  /** What the last generation's exit means; read once per run. */
  takeOutcome: () => SupervisedMurcottdOutcome
  /** Stops and waits for a committed server no generation has taken over yet, so a stop leaves none behind. */
  close: () => Promise<void>
}

type CutoverOptions = Parameters<typeof executeSupervisedMurcottdCutover>[0]

export function createSupervisedMurcottdUpdate(
  options: Omit<CutoverOptions, 'exit' | 'log'> & {
    /** Starts the selected slot, or the base build for null, owned over IPC; `onChild` sees the process it spawned. */
    serve: (
      slot: ResolvedActiveMurcottdSlot | null,
      onChild: (child: ChildProcess) => void,
      appImageRelaunchTarget: string | null
    ) => Promise<number>
    log?: (line: string) => void
    random?: () => number
    selectBoot?: typeof selectSupervisedMurcottdBoot
    reexec?: typeof reexecSupervisorIntoSlot
    cutover?: typeof executeSupervisedMurcottdCutover
  }
): SupervisedMurcottdUpdate {
  const { appRoot, userDataPath, conn, host } = options
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  const random = options.random ?? Math.random
  const stopped = (): boolean => supervisedStopSignal().aborted
  let outcome: SupervisedMurcottdOutcome = 'none'
  let adopt: RunningMurcottdCandidate | null = null
  let blockedAttempt = 0

  const pause = (ms: number, until: AbortSignal): Promise<void> =>
    new Promise((resolvePause) => {
      const done = (): void => {
        clearTimeout(timer)
        until.removeEventListener('abort', done)
        resolvePause()
      }
      const timer = setTimeout(done, ms)
      until.addEventListener('abort', done, { once: true })
      if (until.aborted) {
        done()
      }
    })

  /** Runs after every exit, even a signal or a stop, so a refusal can clear any pending request on the record instead of leaving it. */
  const settle = async (exit: ServeChildExit): Promise<void> => {
    const result = await (options.cutover ?? executeSupervisedMurcottdCutover)({
      ...options,
      exit,
      log
    })
    switch (result.kind) {
      case 'none':
        return
      case 'activated':
        adopt = result.running
        outcome = 'activated'
        return
      case 'rolled-back':
        outcome = 'again'
        return
      case 'interrupted':
        outcome = 'stop'
        return
      case 'fenced':
        log(`[serve] Stopping supervision: ${result.reason}`)
        outcome = 'stop'
        return
      case 'unresolved':
        log(`[serve] ${result.reason}`)
        outcome = 'again'
    }
  }

  const blocked = async (boot: SupervisedMurcottdBootBlocked): Promise<number> => {
    log(`[serve] ${boot.diagnostic}`)
    if (!boot.retry) {
      outcome = 'stop'
      return 0
    }
    const delayMs = standbyDelayMs(blockedAttempt++, random)
    log(`[serve] Checking the server's activation state again in ${Math.round(delayMs / 1000)}s.`)
    await pause(delayMs, supervisedStopSignal())
    outcome = 'again'
    return 0
  }

  const runGeneration = async (appImageRelaunchTarget: string | null): Promise<number> => {
    outcome = 'none'
    const exit: ServeChildExit = { pid: null, code: null, signal: null }
    const adopted = adopt
    adopt = null
    const watch = (child: ChildProcess): void => {
      exit.pid = child.pid ?? null
      child.once('exit', (code, signal) => Object.assign(exit, { code, signal }))
    }
    let code: number
    try {
      if (adopted) {
        code = await superviseAdopted(adopted, options.spawnChild, watch, exit)
      } else {
        const boot = await (options.selectBoot ?? selectSupervisedMurcottdBoot)({
          appRoot,
          userDataPath,
          conn,
          host,
          log
        })
        if (stopped()) {
          return 0
        }
        if (boot.kind === 'blocked') {
          return await blocked(boot)
        }
        let slot: ResolvedActiveMurcottdSlot | null = null
        if (boot.kind === 'active') {
          const moved = (options.reexec ?? reexecSupervisorIntoSlot)({
            slot: boot.slot,
            baseAppRoot: appRoot
          })
          if (moved.kind === 'blocked') {
            return await blocked(moved)
          }
          if (moved.kind === 'reexeced') {
            outcome = 'stop'
            return 0
          }
          slot = boot.slot
        }
        blockedAttempt = 0
        code = await options.serve(slot, watch, appImageRelaunchTarget)
      }
    } catch (error) {
      // A server ended by a signal may still have left a request that must be refused on the record.
      await settle(exit)
      if (outcome === 'none') {
        throw error
      }
      return 0
    }
    await settle(exit)
    return code
  }

  return {
    runGeneration,
    takeOutcome: () => {
      const taken = outcome
      outcome = 'none'
      return taken
    },
    close: async () => {
      const running = adopt
      adopt = null
      if (running) {
        running.handoff.release()
        await stopServeChildAndWait(running.child)
      }
    }
  }
}

/** A committed candidate is already serving: ordinary supervision attaches to it instead of spawning. */
async function superviseAdopted(
  running: RunningMurcottdCandidate,
  spawnChild: (spec: ProcessSpec) => ChildProcess,
  watch: (child: ChildProcess) => void,
  exit: ServeChildExit
): Promise<number> {
  const { spec, child, handoff } = running
  const ended = handoff.observedExit()
  if (ended) {
    handoff.release()
    Object.assign(exit, { pid: child.pid ?? null, ...ended })
    if (ended.code === null) {
      throw serveSignalExitError(ended.signal)
    }
    return ended.code
  }
  watch(child)
  const supervised = superviseForegroundServe({
    spec,
    spawnChild,
    child,
    handoffPath: null,
    expectedHandoff: null
  })
  handoff.release()
  return supervised
}

/** Composes the update controller for a Linux server tarball or desktop package; returns null for every other install. */
export async function createSupervisedMurcottdUpdateForLaunch(
  options: Omit<CutoverOptions, 'exit' | 'log' | 'conn' | 'host' | 'spawnChild'> & {
    arch: 'x64' | 'arm64'
    serve: (
      slot: ResolvedActiveMurcottdSlot | null,
      onChild: (child: ChildProcess) => void,
      appImageRelaunchTarget: string | null
    ) => Promise<number>
  }
): Promise<SupervisedMurcottdUpdate | null> {
  // Unreadable means a package mid-install: each generation waits for it instead of skipping the slot.
  const base = await readSupervisedMurcottdBase(options.appRoot, options.userDataPath).catch(
    () => 'package' as const
  )
  if (!base || (base !== 'package' && base.runtime === 'standalone-bun')) {
    return null
  }
  const spawnChild = shouldRedactSupervisedStdout(true)
    ? redactingSpawn(spawnProcess)
    : spawnProcess
  return createSupervisedMurcottdUpdate({
    ...options,
    conn: createLocalMurcottdHostTransport(),
    host: getRemoteHostPlatform(`linux-${options.arch}`),
    spawnChild,
    // A package's supervisor stays put: apt cannot swap its copy, and an AppImage's mount must stay open.
    ...(base === 'package' || base.kind === 'package'
      ? { reexec: () => ({ kind: 'in-slot' as const }) }
      : {})
  })
}
