// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7, site/public/cat.js
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.

export type Spring = { home: number[]; value: number[]; speed: number[] }

export const clamp = (x: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, x))

export function ease(start: number, end: number, t: number): number {
  const u = clamp((t - start) / (end - start), 0, 1)
  return u * u * (3 - 2 * u)
}

export function spring(...home: number[]): Spring {
  return { home, value: home.slice(), speed: home.map(() => 0) }
}

/** One spring per axis; small steps keep the same response at different frame rates. True while it moves. */
export function follow(
  { value, speed }: Spring,
  goal: readonly number[],
  elapsed: number
): boolean {
  let moving = false
  for (let i = 0; i < value.length; i++) {
    for (let t = elapsed; t > 0; t -= 1 / 120) {
      const dt = Math.min(t, 1 / 120)
      speed[i] += (100 * (goal[i] - value[i]) - 10 * speed[i]) * dt
      value[i] += speed[i] * dt
    }
    if (Math.abs(goal[i] - value[i]) + Math.abs(speed[i]) * 0.1 < 0.002) {
      value[i] = goal[i]
      speed[i] = 0
    } else {
      moving = true
    }
  }
  return moving
}
