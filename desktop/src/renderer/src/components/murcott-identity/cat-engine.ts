// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7, site/public/cat.js
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
import { NO_CAT, type Cat, type CatOptions } from './cat'
import { CatPose } from './cat-pose'
import { catRenderer, HALF_WIDTH, TOP_Y } from './cat-renderer'
import { clamp } from './cat-spring'

/** How tall the picture is for its width: room for the toes under the ledge. */
export const CAT_ASPECT = 0.9

const CONTROLS = 'a, button, input, select, textarea, [contenteditable]'

/** The cat on `canvas`, as wide as its layout box. Without WebGL2 it is one that draws nothing. */
export function mountCat(canvas: HTMLCanvasElement, options: CatOptions): Cat {
  const { surface, still = false, riseMs = 1200, aspect = CAT_ASPECT, onShown } = options
  // The canvas may live in another window than this script.
  const doc = canvas.ownerDocument
  const view = doc.defaultView
  const gl = view
    ? canvas.getContext('webgl2', { antialias: true, powerPreference: 'low-power' })
    : null
  let draw = gl && catRenderer(gl, canvas)
  if (!view || !gl || !draw) {
    return NO_CAT
  }

  const pose = new CatPose()
  const heard = new view.AbortController()
  const clock = (): number => view.performance.now()
  let nextBlink = clock() + 3400
  let seed = 20261220
  let frame = 0
  let blinkTimer = 0
  let releaseTimer = 0
  let entered: number | null = null
  let last = 0
  let shown = false
  let following = true
  let pointer: PointerEvent | null = null
  let aimPending = false
  let touchReady = 0

  function requestFrame(): void {
    if (!frame && draw && entered !== null && !doc.hidden) {
      frame = view!.requestAnimationFrame(update)
    }
  }

  function update(now: number): void {
    frame = 0
    if (!options.opening && last && now - last < 15.5) {
      return requestFrame()
    }
    paint(now)
  }

  function paint(now: number): void {
    if (!draw || entered === null || !canvas.width) {
      return
    }
    if (aimPending) {
      aim(false)
    }
    const rise = still ? 1 : clamp((now - entered) / riseMs, 0, 1)
    const dt = last ? Math.min((now - last) / 1000, 0.05) : 1 / 60
    const next = pose.step(now, dt, rise, now < touchReady)
    draw(next.frame)
    if (!shown) {
      shown = true
      onShown?.(true)
    }
    if (next.moving && !still) {
      requestFrame()
    }
    last = frame ? now : 0
  }

  // Most of the time the cat is still. Sleep between gestures.
  function scheduleBlink(): void {
    view!.clearTimeout(blinkTimer)
    if (still || doc.hidden || !draw) {
      return
    }
    blinkTimer = view!.setTimeout(
      () => {
        pose.blink(clock())
        seed = (Math.imul(seed, 1103515245) + 12345) & 0x7fffffff
        nextBlink = clock() + 2800 + (2400 * (seed % 1000)) / 1000
        requestFrame()
        scheduleBlink()
      },
      options.opening ? Math.max(0, nextBlink - clock()) : 2800 + Math.random() * 2400
    )
  }

  function start(from: number): void {
    entered = from
    last = 0
    scheduleBlink()
    if (still) {
      paint(clock())
    } else {
      requestFrame()
    }
  }

  function aim(pressed: boolean): void {
    aimPending = false
    if (!pointer) {
      return
    }
    const box = canvas.getBoundingClientRect()
    if (!box.width) {
      return
    }
    const scale = (2 * HALF_WIDTH) / box.width
    const x = (pointer.clientX - box.left) * scale - HALF_WIDTH
    const y = TOP_Y - (pointer.clientY - box.top) * scale
    pose.aim(x, y, clock(), pressed)
  }

  function rest(): void {
    view!.clearTimeout(releaseTimer)
    pointer = null
    touchReady = 0
    aimPending = false
    pose.rest()
    requestFrame()
  }

  function press(event: PointerEvent): void {
    if (!following) {
      return
    }
    if (!event.isPrimary) {
      return rest()
    }
    if (event.button !== 0 || (event.target as Element).closest(CONTROLS)) {
      return
    }
    view!.clearTimeout(releaseTimer)
    // Follow immediately. Give a tap a short head start before committing to a swat or a stroke.
    touchReady = event.pointerType === 'touch' ? clock() + 100 : 0
    pointer = event
    aim(true)
    requestFrame()
  }

  function track(event: PointerEvent): void {
    if (!following) {
      return
    }
    const touch = event.pointerType === 'touch' || pointer?.pointerType === 'touch'
    if (touch && event.pointerId !== pointer?.pointerId) {
      return
    }
    view!.clearTimeout(releaseTimer)
    if (!(event.buttons & 1)) {
      pose.stopStroke()
    }
    pointer = event
    aimPending = true
    requestFrame()
  }

  function release(event: PointerEvent): void {
    if (pointer?.pointerId !== event.pointerId) {
      return
    }
    if (event.pointerType !== 'touch') {
      return track(event)
    }
    // A tap can begin and end between two frames. Let the cat glance
    // at that spot before looking back up at the star.
    if (clock() >= touchReady) {
      return rest()
    }
    pointer = null
    aimPending = false
    pose.letGo()
    releaseTimer = view!.setTimeout(rest, 300)
    requestFrame()
  }

  function cancel(event: PointerEvent): void {
    if (pointer?.pointerId === event.pointerId) {
      rest()
    }
  }

  function stop(): void {
    view!.cancelAnimationFrame(frame)
    view!.clearTimeout(blinkTimer)
    view!.clearTimeout(releaseTimer)
    frame = last = 0
  }

  function resize(): void {
    const ratio = Math.min(view!.devicePixelRatio, 2)
    const width = options.opening ? 768 : Math.min(1600, Math.round(canvas.offsetWidth * ratio))
    if (!width || width === canvas.width) {
      return
    }
    canvas.width = width
    canvas.height = Math.ceil(width * aspect)
    // A resized canvas is blank: fill it before it is shown.
    paint(clock())
  }

  // As on the site: nothing runs while the page is hidden, and it comes up again when it is back.
  function visibility(): void {
    if (entered === null || still) {
      return
    }
    stop()
    if (!doc.hidden) {
      pose.reset()
      start(options.opening || !following ? -Infinity : clock())
    }
  }

  const listening = { signal: heard.signal }
  if (!still) {
    const passive = { signal: heard.signal, passive: true }
    surface.addEventListener('pointerdown', press, passive)
    surface.addEventListener('pointermove', track, passive)
    surface.addEventListener('pointerup', release, passive)
    surface.addEventListener('pointercancel', cancel, passive)
    surface.addEventListener('pointerleave', cancel, passive)
    view.addEventListener('blur', rest, listening)
  }
  doc.addEventListener('visibilitychange', visibility, listening)
  canvas.addEventListener(
    'webglcontextlost',
    (event) => {
      event.preventDefault()
      stop()
      draw = null
      shown = false
      onShown?.(false)
    },
    listening
  )
  canvas.addEventListener(
    'webglcontextrestored',
    () => {
      draw = catRenderer(gl, canvas)
      if (entered !== null) {
        start(-Infinity)
      }
    },
    listening
  )
  const layout = new view.ResizeObserver(resize)
  layout.observe(canvas)
  resize()

  return {
    enter: () => start(still ? -Infinity : clock()),
    settle: () => {
      if (entered !== -Infinity) {
        start(-Infinity)
      }
    },
    dispose: () => {
      stop()
      heard.abort()
      layout.disconnect()
      entered = null
      gl.getExtension('WEBGL_lose_context')?.loseContext()
    },
    follows: (on) => {
      if (following !== on) {
        following = on
        rest()
      }
    },
    tuckPaws: (on) => {
      pose.tuck(on, still)
      wake()
    },
    raisePaws: () => {
      if (still) {
        pose.tuck(false, true)
      } else {
        pose.raise(clock())
      }
      wake()
    },
    holdLedge: (by) => {
      if (pose.ledgeHeld !== by) {
        pose.ledgeHeld = by
        wake()
      }
    },
    sinkLedge: (by) => {
      const sunk = by * 2 * HALF_WIDTH
      if (pose.ledgeSunk !== sunk) {
        pose.ledgeSunk = sunk
        wake()
      }
    },
    hang: () => pose.hang(clock())
  }

  function wake(): void {
    if (still) {
      paint(clock())
    } else {
      requestFrame()
    }
  }
}
