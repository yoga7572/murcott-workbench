// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7,
// ui/packages/zan_shell/src/onboarding.pion
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
import { mountCat } from './cat-engine'
import { MotionRuns } from './motion-runs'
import { openingLight } from './opening-light'
import { openingDim, OPENING_MS, smooth, TUNE } from './opening-tune'
import { groundIn, layoutScene } from './scene-layout'

/** The name the shell knows the overlay by (shell/window/first-run.mjs). */
const STAGE = 'murcott-first-run'
const COAT = '#2a1a20'
/** Room under the paws for the coat, which runs on down over the dock until the light is off it. */
const ASPECT = 1.1
const HAND_OVER_MS = 240

/** What the system keeps clear along the display's foot. Asked of this window: the overlay's own screen is not settled at first. */
function dockHeight(): number {
  const { height, availHeight, availTop = 0 } = window.screen as Screen & { availTop?: number }
  // On a display laid under another one `availTop` counts from the other's top; no dock is then taken for one.
  const left = height - availTop - availHeight
  return left > 0 && left < height / 4 ? left : 0
}

function layer(
  doc: Document,
  tag: 'div' | 'canvas',
  style: Partial<CSSStyleDeclaration>
): HTMLElement {
  const element = doc.createElement(tag)
  Object.assign(element.style, { position: 'absolute', top: '0', left: '0' }, style)
  doc.body.append(element)
  return element
}

/**
 * The opening over the whole display, in a see-through window the shell lays over it. It ends with the
 * scene drawn in to where the card is in `page`; `onEnd` shows the card there, and the overlay goes.
 * Null where the shell gives no such window: the opening then plays inside this one.
 */
export function playOnStage(page: HTMLElement, onEnd: () => void): (() => void) | null {
  const stage = window.open('about:blank', STAGE)
  if (!stage) {
    return null
  }
  const doc = stage.document
  Object.assign(doc.body.style, { margin: '0', overflow: 'hidden', background: 'transparent' })
  const full = { width: '100vw', height: '100vh' }
  const dim = layer(doc, 'div', { ...full, background: '#000', opacity: '0' })
  const light = layer(doc, 'canvas', full) as HTMLCanvasElement
  const ground = layer(doc, 'div', { opacity: '0' })
  // The cat's body as it is seen through the dock it comes up behind.
  const behindDock = layer(doc, 'div', { top: 'auto', bottom: '0', background: COAT, opacity: '0' })
  const cat = layer(doc, 'canvas', {
    display: 'block',
    opacity: '0',
    transformOrigin: 'top left'
  }) as HTMLCanvasElement
  const glass = getComputedStyle(page)
  ground.style.background = glass.getPropertyValue('--card')

  const shining = openingLight(light)
  let clock = 0
  let drawnIn = 0
  let dockShade = 0
  let entered = false
  let shown = false
  let over = false
  // Should the overlay's frames never come, the card still does.
  const late = window.setTimeout(() => {
    onEnd()
    end()
  }, OPENING_MS + 3000)
  const drawn = mountCat(cat, {
    surface: doc.documentElement,
    riseMs: TUNE.CAT_RISE_MS,
    aspect: ASPECT,
    onShown: (now) => {
      shown = now
    }
  })

  function apply(): void {
    const { innerWidth: w, innerHeight: h, screenX, screenY } = stage!
    const dock = dockHeight()
    // The card's middle in this window, on the display.
    const box = page.getBoundingClientRect()
    const chrome = window.outerHeight - window.innerHeight
    const centre = {
      x: window.screenX + box.left + box.width / 2 - screenX,
      y: window.screenY + chrome + box.top + box.height / 2 - screenY
    }
    const at = layoutScene({ w, h, centre, dock, dockShade }, { drawnIn, toIcon: 0, free: 0 })
    dim.style.opacity = String(openingDim(clock))
    shining?.draw(clock, 1 - at.drawn)
    ground.style.transform = `translate(${at.card.x}px, ${at.card.y}px)`
    ground.style.width = `${at.card.w}px`
    ground.style.height = `${at.card.h}px`
    ground.style.borderRadius = `${TUNE.RADIUS * at.drawn}px`
    ground.style.opacity = String(groundIn(drawnIn))
    const big = layoutScene({ w, h }, { drawnIn: 0, toIcon: 0, free: 0 }).cat.w
    cat.style.width = `${big}px`
    cat.style.height = `${big * ASPECT}px`
    cat.style.transform = `translate(${at.card.x + at.cat.x}px, ${at.card.y + at.cat.y}px) scale(${at.cat.w / big})`
    cat.style.opacity = entered && shown ? '1' : '0'
    drawn.sinkLedge(at.sunk)
    behindDock.style.height = `${dock}px`
    behindDock.style.width = `${at.cat.w * 0.86}px`
    behindDock.style.left = `${w / 2 - at.cat.w * 0.43}px`
    behindDock.style.opacity = String(dockShade * (1 - smooth(0, 0.3, at.drawn)))
  }

  const runs = new MotionRuns(stage, apply)
  function end(): void {
    if (over) {
      return
    }
    over = true
    window.clearTimeout(late)
    runs.stop()
    drawn.dispose()
    shining?.dispose()
    stage!.close()
  }
  runs.start('clock', OPENING_MS, (u) => {
    clock = u * OPENING_MS
  })
  runs.start(
    'cat',
    TUNE.CAT_RISE_MS,
    (u) => {
      if (!entered) {
        entered = true
        drawn.enter()
      }
      dockShade = smooth(0.3, 0.7, u)
    },
    undefined,
    TUNE.CAT_AT
  )
  runs.start(
    'draw in',
    TUNE.SHRINK_MS,
    (u) => {
      drawnIn = u
    },
    () => {
      onEnd()
      // The card is under it by now, on glass where this one is plain: one goes as the other shows.
      runs.start(
        'hand over',
        HAND_OVER_MS,
        (u) => {
          doc.body.style.opacity = String(1 - u)
        },
        end
      )
    },
    TUNE.SHRINK_AT
  )
  // Closed from outside, the card must still come.
  stage.addEventListener('pagehide', () => {
    if (!over) {
      over = true
      window.clearTimeout(late)
      runs.stop()
      onEnd()
    }
  })
  apply()
  return end
}
