// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7, site/public/cat.js;
// the tuck and the return of the paws from ui/packages/zan_shell/src/onboarding_cat.pion there.
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
import type { CatFrame } from './cat-renderer'
import { clamp, ease, follow, spring, type Spring } from './cat-spring'

/** Where the ledge the paws rest on lies, and how far under it they rest, so the toes hang over its edge. */
const LEDGE = -0.2
const HANG = 0.09
/** Where it looks with nothing to follow. */
const STAR = [0.64, 0.77] as const
const HOLD_OPEN = 480
const CURL_TIME = 190
const PAWS_UP_MS = 900

type Paw = Spring & { side: number }

/** Where the cat's springs are, and what it is reacting to. Drawing and events are the engine's. */
export class CatPose {
  private readonly eyes = spring(...STAR)
  private readonly head = spring(...STAR)
  private readonly fur = spring(0, 0)
  private readonly expression = spring(0, 0, 0, 0)
  private readonly paws: Paw[] = [-1, 1].map((side) => ({
    ...spring(0.79 * side, LEDGE - HANG, 0, 0),
    side
  }))
  private target: readonly number[] = STAR
  private side = 0
  private pounce = 0
  private chase = 0
  private pointX = 0
  private pointY = 0
  private caught = false
  private petting = false
  private comfort = 0
  private browY = 0
  private browTilt = 0
  private fingerX = 0
  private fingerY = 0
  private trailX = 0
  private trailY = 0
  private gesture = 0
  private twitchLeft = true
  private pawsAsked = 0
  private tucked = 0
  private pawsUpAt = -Infinity
  /** Set by the page: how far the ledge stays while the paws are let go, and how far the coat runs on under it. */
  ledgeHeld = 0
  ledgeSunk = 0

  aim(x: number, y: number, now: number, pressed: boolean): void {
    const distance = Math.hypot(x, y - 0.178, 0.31)
    this.target = [x / distance, (y - 0.178) / distance]
    // Decide on contact, so a drag that starts on the face keeps steering
    // the gaze even if it crosses the forehead. Allow for the head bowing.
    const height = y - this.browY - this.browTilt * x
    const forehead =
      this.browY > -0.36 && Math.abs(x) < 0.62 && height > 0.45 && height < 0.88 - 0.22 * x * x
    if (pressed && forehead) {
      this.petting = true
      this.trailX = x
      this.trailY = y
    }
    if (this.petting) {
      if (Math.abs(x) > 0.8 || height < 0.28 || height > 1.04) {
        this.petting = false
      } else {
        this.fingerX = x
        this.fingerY = y
      }
    }
    // Wait for the pointer to come down from the ears to the face.
    // Give the current paw some leeway at the nose and silhouette.
    const near =
      !this.petting &&
      !forehead &&
      y > -0.25 &&
      Math.hypot(x / 1.14, (y - 0.21) / 0.59) < (this.side ? 1.08 : 1)
    const closest = Math.abs(x) < 0.16 && this.side ? this.side : Math.sign(x) || 1
    const next = near ? closest : 0
    if (next !== this.side || Math.hypot(x - this.pointX, y - this.pointY) > 0.018) {
      if (next !== this.side || now - this.chase > HOLD_OPEN + CURL_TIME) {
        this.pounce = now
      }
      this.chase = now
      this.caught = false
      this.pointX = x
      this.pointY = y
    }
    this.side = next
  }

  rest(): void {
    this.letGo()
    this.target = STAR
  }

  /** The hand is gone but the gaze stays where it was. */
  letGo(): void {
    this.petting = this.caught = false
    this.side = 0
  }

  stopStroke(): void {
    this.petting = false
  }

  blink(now: number): void {
    this.gesture = now
    this.twitchLeft = !this.twitchLeft
  }

  /** The paws let go of the ledge and out of sight, or back on it. */
  tuck(on: boolean, atOnce: boolean): void {
    this.pawsAsked = on ? 1 : 0
    if (atOnce) {
      this.tucked = this.pawsAsked
    }
  }

  /** The paws back as on the way in: up open from behind the ledge, then set down on it. */
  raise(now: number): void {
    this.pawsAsked = 0
    this.pawsUpAt = now
  }

  /** Every spring home, as before anything was followed. */
  reset(): void {
    this.rest()
    this.gesture = this.comfort = this.browY = this.browTilt = 0
    for (const state of [this.eyes, this.head, this.fur, this.expression, ...this.paws]) {
      state.value = state.home.slice()
      state.speed.fill(0)
    }
  }

  /** One step of `dt` seconds to `now` (ms), `rise` (0..1) of the way in. `tapping`: a touch not yet committed. */
  step(
    now: number,
    dt: number,
    rise: number,
    tapping: boolean
  ): { frame: CatFrame; moving: boolean } {
    let moving = follow(this.eyes, this.target, dt * 2.4) || tapping
    if (follow(this.head, this.target, dt)) {
      moving = true
    }
    if (Math.abs(this.pawsAsked - this.tucked) > 0.002) {
      this.tucked += (this.pawsAsked - this.tucked) * (1 - Math.exp(-dt * 9))
      moving = true
    } else {
      this.tucked = this.pawsAsked
    }
    const pawsUp = clamp((now - this.pawsUpAt) / PAWS_UP_MS, 0, 1)
    if (this.stepStroke(dt, tapping)) {
      moving = true
    }
    // Angular velocity bends the coat against the turn. Its own spring
    // lets the tips settle after the skull stops, without idle noise.
    const drag = [
      clamp(-this.head.speed[0] * 0.076, -0.62, 0.62),
      clamp(-this.head.speed[1] * 0.046, -0.4, 0.4)
    ]
    if (follow(this.fur, drag, dt * 1.65)) {
      moving = true
    }

    // Follow with the toes spread. Only start the scoop after the pointer
    // settles, so a moving target can't close the paw mid-reach.
    const still = this.side ? now - this.chase : Infinity
    const grip = still - HOLD_OPEN
    const reaching = grip < CURL_TIME && !tapping
    if (this.stepPaws(now, dt, grip, reaching)) {
      moving = true
    }
    const afterGrip = grip - CURL_TIME
    const smiling = this.caught && afterGrip >= 120 && afterGrip < 340
    const face = [
      this.side ? 1 : 0,
      reaching ? 1 : 0,
      smiling && this.pointX < 0.6 ? 1 : 0,
      smiling && this.pointX > -0.6 ? 1 : 0
    ]
    if (follow(this.expression, face, dt * 1.9)) {
      moving = true
    }
    const blinkAge = Math.max(0, now - this.gesture)
    return {
      frame: this.frame(blinkAge, reaching || smiling, rise, pawsUp),
      moving:
        rise < 1 ||
        pawsUp < 1 ||
        moving ||
        reaching ||
        (this.caught && afterGrip < 340) ||
        (this.gesture > 0 && blinkAge < 500)
    }
  }

  /** A short, damped trail combs the fur along the drag. A held press and a released stroke both settle. */
  private stepStroke(dt: number, tapping: boolean): boolean {
    if (!this.petting && !this.comfort) {
      return false
    }
    const goal = this.petting && !tapping ? 1 : 0
    this.comfort += (goal - this.comfort) * (1 - Math.exp(-dt * (this.petting ? 14 : 8)))
    const lag = Math.exp(-dt * 9)
    this.trailX = this.fingerX + clamp((this.trailX - this.fingerX) * lag, -0.29, 0.29)
    this.trailY = this.fingerY + clamp((this.trailY - this.fingerY) * lag, -0.19, 0.19)
    const left =
      Math.abs(goal - this.comfort) +
      Math.hypot(this.fingerX - this.trailX, this.fingerY - this.trailY)
    if (left >= 0.002) {
      return true
    }
    this.comfort = goal
    this.trailX = this.fingerX
    this.trailY = this.fingerY
    return false
  }

  private stepPaws(now: number, dt: number, grip: number, reaching: boolean): boolean {
    let moving = false
    const age = this.side ? now - this.pounce : Infinity
    for (const hand of this.paws) {
      const mine = reaching && hand.side === this.side
      let goal = hand.home
      if (mine && age > 45) {
        const sweep = clamp(grip / 155, 0, 1)
        const x = clamp(this.pointX * hand.side + 0.13, 0.22, 0.79)
        const y = clamp(this.pointY - 0.13, LEDGE + 0.19, LEDGE + 0.268)
        goal = [hand.side * (x - 0.095 * sweep), y - 0.1 * sweep, 1, age > 80 && grip < 0 ? 1 : 0]
        const miss = Math.hypot(this.pointX - hand.value[0], this.pointY - hand.value[1] - 0.13)
        if (hand.value[3] > 0.8 && miss < 0.24) {
          this.caught = true
        }
      }
      if (follow(hand, goal, dt * (mine ? 2.45 : 1.7))) {
        moving = true
      }
      // Leave room for the outer toe on a fast centre-to-edge sweep.
      if (hand.value[0] * hand.side > 0.805) {
        hand.value[0] = 0.805 * hand.side
        hand.speed[0] = 0
      }
    }
    return moving
  }

  private frame(blinkAge: number, busy: boolean, rise: number, pawsUp: number): CatFrame {
    const [curious, focused, left, right] = this.expression.value
    const [first, second] = this.paws
    // Keep the pupil on the globe even when the spring overshoots.
    const gaze = (0.58 - 0.12 * curious) / Math.max(1, Math.hypot(...this.eyes.value))
    const [turn, lift] = this.head.value
    const tilt = clamp(0.07 + 0.36 * turn, -0.26, 0.3)
    // Straighten up when looking down so both pupils clear the horizon.
    const down = clamp(-lift, 0, 1)
    const blinks = this.gesture > 0
    const blink = blinks && blinkAge < 180 && !busy ? Math.sin((Math.PI * blinkAge) / 180) : 0
    const flick =
      blinks && blinkAge < 500
        ? 0.087 * Math.sin(blinkAge * 0.021) * Math.exp(-blinkAge * 0.006)
        : 0
    const ear = -0.05 * curious + 0.08 * focused + 0.153 * this.comfort
    const bow = ease(0, 1, this.comfort)
    const roll = tilt * (1 - 0.8 * down) * (1 - 0.2 * focused) * (1 - bow) + 0.15 * turn * bow
    const pitch = Math.max(-0.012, lift * 0.07) * (1 - bow) - 0.103 * bow
    const shut = Math.max(blink, ease(0.06, 0.84, this.comfort))

    // Show both open paws on the way up. Curl the toes before the
    // wrists settle, easing back into the live pointer pose.
    const raised = Math.max(1 - ease(0.62, 1, rise), 1 - ease(0.5, 1, pawsUp))
    const spread = Math.max(1 - ease(0.61, 0.83, rise), 1 - ease(0.48, 0.78, pawsUp))
    const offset = -1.92 * Math.max(0, 1 - rise / 0.68) ** 3
    const live = 1 - raised
    // Lean away from a raised paw, then bow into the stroke. Project
    // the fingertip back into the same space as the coat roots.
    const shiftX = 0.034 * live * (first.value[2] - second.value[2])
    const shiftY =
      0.061 * (0.9 * raised + live * Math.max(first.value[2], second.value[2])) -
      0.059 * this.comfort
    this.browTilt = roll
    this.browY = offset + shiftY
    const hand = ({ home, value }: Paw): number[] => [
      home[0] * raised + value[0] * live,
      home[1] * raised + value[1] * live - 0.9 * this.tucked,
      0.9 * raised + value[2] * live,
      spread * raised + value[3] * live
    ]
    return {
      look: [this.eyes.value[0] * gaze, this.eyes.value[1] * gaze],
      pose: [roll, turn * (0.3 - 0.18 * bow), pitch],
      pet: this.comfort,
      stroke: [
        this.fingerX - shiftX,
        this.fingerY - this.browY,
        this.fingerX - this.trailX,
        this.fingerY - this.trailY
      ],
      ears: [
        ear + 0.08 * left + (this.twitchLeft ? flick : 0),
        ear + 0.08 * right + (this.twitchLeft ? 0 : flick)
      ],
      sway: this.fur.value,
      headShift: [shiftX, shiftY],
      hands: [hand(first), hand(second)],
      mood: [curious, focused],
      lids: [clamp(left, shut, 1), clamp(right, shut, 1)],
      entrance: [offset, 0.306 * ease(0.12, 0.46, rise) * raised],
      // With the paws let go there is no ledge to end at: the coat runs on to the picture's foot.
      ledge: LEDGE - Math.max(0.6 * this.tucked * (1 - this.ledgeHeld), this.ledgeSunk),
      openPaws: spread > 0 || first.value[3] > 0 || second.value[3] > 0
    }
  }

  /** How far the toes hang over the ledge (1: resting on it; 0: let go, or held up). */
  hang(now: number): number {
    const up = clamp((now - this.pawsUpAt) / PAWS_UP_MS, 0, 1)
    return (1 - ease(0, 0.1, this.tucked)) * ease(0.5, 1, up)
  }
}
