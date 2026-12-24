/** Startup phase timing for the real-distro lane; inert unless its launch env sets the variable. */
export const MURCOTTD_STARTUP_TIMING_ENV = 'MURCOTT_E2E_MURCOTTD_STARTUP_TIMING'

export const MURCOTTD_STARTUP_TIMING_PREFIX = '[murcottd] startup timing '

/** Each phase's start and end, in ms since this process started. */
type MurcottdStartupPhase = [name: string, startMs: number, endMs: number]

export function createMurcottdStartupTiming(
  env: NodeJS.ProcessEnv = process.env,
  now: () => number = () => performance.now(),
  write: (line: string) => void = (line) => console.error(line),
  onPhaseStart?: (name: string) => void
) {
  const enabled = env[MURCOTTD_STARTUP_TIMING_ENV] === '1'
  const phases: MurcottdStartupPhase[] = []
  return {
    async time<T>(name: string, run: () => Promise<T>): Promise<T> {
      onPhaseStart?.(name)
      if (!enabled) {
        return run()
      }
      const startMs = now()
      try {
        return await run()
      } finally {
        phases.push([name, Math.round(startMs), Math.round(now())])
      }
    },
    /** One stderr line, so it lands in the slot log and never in the readiness stdout. */
    report(): void {
      if (enabled) {
        write(
          `${MURCOTTD_STARTUP_TIMING_PREFIX}${JSON.stringify({ readyMs: Math.round(now()), phases })}`
        )
      }
    }
  }
}

export function createMurcottdStartupTimingForHost(onPhaseStart?: (name: string) => void) {
  return createMurcottdStartupTiming(undefined, undefined, undefined, onPhaseStart)
}
