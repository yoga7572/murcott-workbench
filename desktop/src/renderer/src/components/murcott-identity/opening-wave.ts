// Port of ui/packages/zan_shell/src/onboarding.pion, 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7.
// MIT License, Copyright (c) 2026 AFK-surf contributors. See THIRD_PARTY.md.
import { mix, OPENING_MS, openingPhase, openingSpring, smooth, TUNE } from './opening-tune'

const COLS = 12
const ROWS = 32
const COUNT = Math.floor(Math.min(180, Math.max(8, OPENING_MS * 0.024)))
const BAND = 1243.55 / 2556
const MESH = 2
const BLUR = 8
const HINT_LIFT = 1

function recoil(seconds: number): number {
  const l = Math.max(seconds - 0.105, 0) * 0.7 * 0.7
  return 1 - Math.exp(-3 * l) * (Math.cos(11.87434 * l) + 0.252646 * Math.sin(11.87434 * l))
}

// One track for the compositor. It samples the live desktop in-place, with no pixel data in JS.
export function openingWave(): { grid: Float32Array; effects: Float64Array } {
  const grid = new Float32Array(COUNT * (COLS + 1) * (ROWS + 1) * 2)
  const effects = new Float64Array(COUNT * 3)
  let point = 0
  for (let frame = 0; frame < COUNT; frame++) {
    const ms = (OPENING_MS * frame) / (COUNT - 1)
    const { hint, shock } = openingPhase(ms)
    const on = shock > 0 ? 1 : 0
    const gone = smooth(TUNE.SHRINK_AT, OPENING_MS, ms)
    const lift = openingSpring(hint, 0, 0.1) * (1 - openingSpring(shock, 0, 1) * on) * HINT_LIFT
    const ridge = mix(-0.18, TUNE.RIDGE_TO, openingSpring(shock, 0.105, 1.068) * on)
    const ridgeOn = (1 - openingSpring(shock, 0.105, 0.46) * on) * on
    const ring = 0.12 + 0.16 * recoil(shock) * on + 0.035 * openingSpring(shock, 0.105, 0.3) * on
    const ringOn = openingSpring(shock, 0.105, 3) * on * (1 - gone)
    for (let r = 0; r <= ROWS; r++) {
      const v = r / ROWS
      const y = 1 - v
      const depth = Math.max(0, Math.min(1, (BAND - y) / BAND))
      const raised = depth * mix(0.25, 0.34, smooth(0.75, 1, depth)) * BAND * lift
      for (let c = 0; c <= COLS; c++) {
        const u = c / COLS
        const x = (u - 0.5) * 2
        const normal = Math.sqrt(0.0081 * x * x + 1)
        const d = y - (ridge + TUNE.CURVE * x * x)
        const q = d / TUNE.RIDGE_W
        const lens = -2 * q * Math.exp(-q * q)
        const body = Math.exp(-((d / 0.17) ** 2))
        const by = (lens * 0.01 * TUNE.REFRACT + body * 0.0035 * MESH) * ridgeOn
        const rq = (y - (ring + 0.03 * x * x)) / 0.085
        const rby = -2 * rq * Math.exp(-rq * rq) * 0.0035 * TUNE.RECOIL * ringOn
        const motion = (by + rby) / normal
        grid[point++] = u - 0.09 * x * motion - 0.1 * x * Math.abs(x) * body * MESH * ridgeOn
        grid[point++] = v - raised - motion
      }
    }
    const dimOn = Math.max(openingSpring(hint, 0, 0.4), openingSpring(shock, 0, 1.1) * on)
    const dim = mix(TUNE.DIM, TUNE.DIM_REST, openingSpring(shock, 0.36, 0.5) * on) * dimOn
    const soft = Math.max(
      0.5 * openingSpring(hint, 0, 0.64) * (1 - openingSpring(shock, 0, 1) * on),
      0.875 * (1 - openingSpring(shock, 0.13, 0.46) * on) * on
    )
    effects.set([BLUR * soft * (1 - gone), dim / (1 + gone), 1 - gone * gone], frame * 3)
  }
  return { grid, effects }
}
