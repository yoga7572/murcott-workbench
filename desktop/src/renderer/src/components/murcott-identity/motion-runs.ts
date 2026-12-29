type Run = { from: number; ms: number; step: (u: number) => void; done?: () => void }

/**
 * Runs that go 0..1 over their own time, all on one frame loop that ends with the last of them. Frames are
 * `view`'s; the time is this script's, since a window just opened may still start its own clock over.
 */
export class MotionRuns {
  private readonly runs = new Map<string, Run>()
  private frame = 0

  constructor(
    private readonly view: Window,
    private readonly afterEach: () => void
  ) {}

  /** `name`: a run started again under the same one takes its place. `wait`: ms before it begins. */
  start(name: string, ms: number, step: Run['step'], done?: () => void, wait = 0): void {
    this.runs.set(name, { from: performance.now() + wait, ms, step, done })
    this.ask()
  }

  stop(): void {
    this.runs.clear()
    this.view.cancelAnimationFrame(this.frame)
    this.frame = 0
  }

  get idle(): boolean {
    return this.runs.size === 0 && this.frame === 0
  }

  private ask(): void {
    if (!this.frame) {
      this.frame = this.view.requestAnimationFrame(() => this.tick())
    }
  }

  private tick(): void {
    this.frame = 0
    const now = performance.now()
    for (const [name, run] of this.runs) {
      if (now < run.from) {
        continue
      }
      const u = Math.min(1, (now - run.from) / run.ms)
      if (u >= 1) {
        this.runs.delete(name)
      }
      run.step(u)
      if (u >= 1) {
        run.done?.()
      }
    }
    this.afterEach()
    if (this.runs.size > 0) {
      this.ask()
    }
  }
}
