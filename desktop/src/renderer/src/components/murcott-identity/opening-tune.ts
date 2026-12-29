// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7,
// ui/packages/zan_shell/src/onboarding_tune.pion, onboarding.pion and arc_import.pion
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.

/** The opening: every timing (ms) and strength of it. */
export const TUNE = {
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
} as const

export const OPENING_MS = TUNE.SHRINK_AT + TUNE.SHRINK_MS

export const mix = (a: number, b: number, u: number): number => a + (b - a) * u

export function smooth(a: number, b: number, x: number): number {
  const t = x <= a ? 0 : x >= b ? 1 : (x - a) / (b - a)
  return t * t * (3 - 2 * t)
}

/** The one spring every part of the opening moves on (mass 2, damping 50, stiffness 300: its step from 0 to 1). */
export function openingSpring(t: number, begin: number, pace: number): number {
  const l = Math.max(t - begin, 0) * 0.7 * pace
  return Math.max(0, Math.min(1, 1 - 3 * Math.exp(-10 * l) + 2 * Math.exp(-15 * l)))
}

/** A spring let go at 0 and at rest at 1 (critically damped: fast away, easing in, no overshoot). */
export function settleSpring(x: number, k = 9): number {
  if (x <= 0) {
    return 0
  }
  if (x >= 1) {
    return 1
  }
  return (1 - (1 + k * x) * Math.exp(-k * x)) / (1 - (1 + k) * Math.exp(-k))
}

/** Seconds into the hint (held at its end) and into the shock wave after it (0 before), `ms` into the opening. */
export function openingPhase(ms: number): { hint: number; shock: number } {
  const hint = (TUNE.HINT_MS / 1000) * TUNE.SPEED
  const at = (ms / 1000) * TUNE.SPEED
  return { hint: Math.min(at, hint), shock: Math.max(at - hint, 0) }
}

/** How dark what is behind the scene has gone: with the hint, more with the shock, then clear as the card draws in. */
export function openingDim(ms: number): number {
  if (ms < 0) {
    return 0
  }
  const { hint, shock } = openingPhase(ms)
  const on = shock > 0 ? 1 : 0
  const dimOn = Math.max(openingSpring(hint, 0, 0.4), openingSpring(shock, 0, 1.1) * on)
  const dim = mix(TUNE.DIM, TUNE.DIM_REST, openingSpring(shock, 0.36, 0.5) * on) * dimOn
  const s = smooth(0, 1, (ms - TUNE.SHRINK_AT) / TUNE.SHRINK_MS)
  return dim * (1 - s * s)
}
