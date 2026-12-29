import { expect, it } from 'vitest'
import { OPENING_MS, openingPhase, openingSpring, TUNE } from './opening-tune'

// The original onboarding_tune.pion table, without HINT_LIFT, MESH, BLUR and WORDS_RISE:
// those four are left out of the port. The remaining seven rows are the port's own card timings.
const original = {
  HINT_MS: 1000,
  SPEED: 1,
  REFRACT: 2.5,
  RECOIL: 2,
  RIDGE_TO: 0.34,
  RIDGE_W: 0.09,
  CURVE: 0.045,
  DIM: 0.5,
  DIM_REST: 0.123,
  GLOW: 1,
  RAINBOW: 1,
  RAINBOW_R: 1,
  RAINBOW_SOFT: 2.4,
  CHROMA: 1,
  MOTES: 1,
  MOTE_RATE: 360,
  MOTE_SIZE: 0.4,
  CAT_AT: 1100,
  CAT_RISE_MS: 1200,
  CAT_BIG: 0.78,
  CAT_W: 250,
  SHRINK_AT: 3480,
  SHRINK_MS: 650,
  SHRINK_SPRING: 7,
  WHITE_FROM: 0.12,
  WHITE_BY: 0.6,
  RADIUS: 26,
  WORDS_MS: 260,
  IMPORT_MS: 440,
  ENTER_MS: 960,
  ENTER_EACH: 600,
  ENTER_GAP: 120,
  ENTER_RISE: 24,
  FREE_MS: 520,
  FREE_WAIT_MS: 200,
  STEP_MS: 380
}

it('preserves every timing and strength of the port', () => {
  expect(TUNE).toEqual(original)
  expect(OPENING_MS).toBe(4130)
  expect(openingPhase(999)).toEqual({ hint: 0.999, shock: 0 })
  expect(openingPhase(1000)).toEqual({ hint: 1, shock: 0 })
  expect(openingPhase(1100).shock).toBeCloseTo(0.1)
  expect(TUNE.CAT_AT).toBe(1100)
  expect(TUNE.CAT_AT + TUNE.CAT_RISE_MS).toBe(2300)
  expect(TUNE.SHRINK_AT).toBe(3480)
  expect(TUNE.SHRINK_AT + TUNE.SHRINK_MS).toBe(4130)
})

it('preserves the mass 2, damping 50, stiffness 300 spring', () => {
  // Roots of 2r² + 50r + 300 = 0 are -10, -15. A zero-position,
  // zero-velocity unit step at scaled time l has response 1 - 3e^(-10l) + 2e^(-15l).
  for (const [t, begin, pace, expected] of [
    [0, 0, 1, 0], [0.1, 0, 1, 0.21011958684808207],
    [0.4, 0, 1, 0.8475609657653015], [1, 0, 1, 0.997319427002036],
    [0.25, 0.1, 0.4, 0.09404314256862412], [1, 0.4, 2, 0.9993321420579317]
  ]) {
    expect(openingSpring(t, begin, pace)).toBeCloseTo(expected, 12)
  }
  expect(openingSpring(0, 1, 1)).toBe(0)
})
