// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7,
// ui/packages/zan_shell/src/onboarding.pion
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
import { NO_CAT, type Cat } from './cat'
import { MotionRuns } from './motion-runs'
import { openingLight, type OpeningLight } from './opening-light'
import { mix, openingDim, OPENING_MS, settleSpring, smooth, TUNE } from './opening-tune'
import { groundIn, layoutScene, type Rect, type SceneParts } from './scene-layout'

const SCRIM = 0.32
const HERO_WORDS = ['title', 'line', 'go'] as const
type Stage = { dock: number; warp: boolean; report: (frame: number[]) => void; settled: () => void }

function place(element: HTMLElement, { x, y, w, h }: Rect, radius: number): void {
  element.style.transform = `translate(${x}px, ${y}px)`
  element.style.width = `${w}px`
  element.style.height = `${h}px`
  element.style.borderRadius = `${radius}px`
}
const fade = (element: HTMLElement, alpha: number): void => {
  element.style.opacity = String(alpha)
}

/** The opening over the window, the card it draws in to, and the card's way from Welcome to the steps. */
export class FirstRunScene {
  private readonly runs: MotionRuns
  private clock = -1
  private drawnIn = 0
  private wordsIn = 0
  private wording = false
  private entered = 0
  private toIcon = 0
  private free = 0
  private catIn = false
  private catShown = false
  private settled = false
  private onSteps = false
  private freed = false
  private cat: Cat | null = null
  private light: OpeningLight | null = null
  private stage?: Stage
  readonly offset = { x: 0, y: 0 }

  constructor(
    private readonly page: HTMLElement,
    readonly parts: SceneParts,
    private readonly options: { still: boolean; onSettled: () => void }
  ) {
    this.runs = new MotionRuns(page.ownerDocument.defaultView ?? window, () => this.apply())
  }

  setCat(cat: Cat | null): void {
    this.cat = cat
  }

  setCatShown(shown: boolean): void {
    this.catShown = shown
    this.apply()
  }

  get following(): boolean {
    return !this.onSteps || this.freed
  }

  move(x: number, y: number): void {
    const w = this.page.clientWidth
    const h = this.page.clientHeight
    const box = this.parts.card.getBoundingClientRect()
    const range = (w + box.width) / 2 - 80
    this.offset.x = Math.max(-range, Math.min(range, x))
    this.offset.y = Math.max(-(h - box.height) / 2, Math.min((h + box.height) / 2 - 80, y))
    this.apply()
  }

  private readonly compilingSince = performance.now()

  prepare(): boolean {
    this.light ??= openingLight(this.parts.light as HTMLCanvasElement)
    // Both renderers check LINK_STATUS synchronously. Skip the desktop effect if setup was slow.
    return (
      !!this.light &&
      !!this.cat &&
      this.cat !== NO_CAT &&
      performance.now() - this.compilingSince < 3000
    )
  }

  /** The opening: dark, the cat over the foot of the window, then the card. */
  open(stage?: Stage): void {
    this.stage = stage
    if (this.options.still) {
      return this.settle()
    }
    this.prepare()
    this.runs.start('clock', OPENING_MS, (u) => {
      this.clock = u * OPENING_MS
    })
    this.runs.start(
      'cat',
      1,
      () => undefined,
      () => {
        this.catIn = true
        this.cat?.enter()
      },
      TUNE.CAT_AT
    )
    this.runs.start(
      'draw in',
      TUNE.SHRINK_MS,
      (u) => {
        this.drawnIn = u
        if (u >= 0.45) {
          this.words()
        }
      },
      () => (stage ? stage.settled() : this.settle()),
      TUNE.SHRINK_AT
    )
    this.apply()
  }

  /** The card. It is there at once where the opening has not played, or played over the display. */
  settle(): void {
    if (this.settled) {
      return
    }
    this.settled = true
    this.clock = -1
    this.light?.dispose()
    this.light = null
    this.drawnIn = 1
    if (!this.catIn) {
      this.catIn = true
      this.cat?.settle()
    }
    if (this.options.still) {
      this.wordsIn = this.entered = 1
    } else {
      this.words()
      this.runs.start('enter', TUNE.ENTER_MS, (u) => {
        this.entered = u
      })
    }
    this.apply()
    this.options.onSettled()
  }

  private words(): void {
    if (this.wording) {
      return
    }
    this.wording = true
    this.runs.start('words', TUNE.WORDS_MS, (u) => {
      this.wordsIn = settleSpring(u)
    })
  }

  /** Welcome's window becoming the steps', the cat drawing in to its tile; or back. */
  showSteps(on: boolean): void {
    if (this.onSteps === on) {
      return
    }
    this.onSteps = on
    this.cat?.follows(!on)
    this.cat?.tuckPaws(on)
    if (!on) {
      this.setFree(false)
    }
    const from = this.toIcon
    const to = on ? 1 : 0
    if (this.options.still) {
      this.toIcon = to
      return this.apply()
    }
    this.runs.start('steps', TUNE.IMPORT_MS, (u) => {
      this.toIcon = mix(from, to, settleSpring(u))
    })
  }

  /** The banner given to the cat alone, big and alive, while there is nothing to show beside it. */
  setFree(on: boolean): void {
    if (this.freed === on) {
      return
    }
    this.freed = on
    const { cat } = this
    const from = this.free
    const to = on ? 1 : 0
    if (!on) {
      cat?.follows(!this.onSteps)
      cat?.tuckPaws(this.onSteps)
    }
    if (this.options.still) {
      this.free = to
      cat?.holdLedge(to)
      if (on) {
        cat?.tuckPaws(false)
      }
      return this.apply()
    }
    let up = !on
    const raise = (): void => {
      if (!up) {
        up = true
        cat?.raisePaws()
        // The banner's room follows the toes for as long as they come up and are set down.
        this.runs.start('toes', 1000, () => undefined)
      }
    }
    this.runs.start(
      'free',
      TUNE.FREE_MS,
      (u) => {
        if (on) {
          cat?.follows(true)
        }
        this.free = mix(from, to, settleSpring(u, 7))
        cat?.holdLedge(smooth(0.6, 0.95, this.free))
        if (u >= 0.4) {
          raise()
        }
      },
      raise,
      // The paws let go first, and the banner closes after them. It opens once the cat is in its tile.
      on ? (this.toIcon >= 0.98 ? 0 : TUNE.IMPORT_MS) : TUNE.FREE_WAIT_MS * from
    )
  }

  /** A step's page coming in as the one before it goes. */
  bringIn(page: HTMLElement): void {
    if (this.options.still) {
      return
    }
    const set = (u: number): void => {
      const come = settleSpring(u, 7)
      fade(page, smooth(0, 0.7, come))
      page.style.transform = `translateY(${12 * (1 - come)}px)`
    }
    set(0)
    this.runs.start('page', TUNE.STEP_MS, set)
  }

  apply(): void {
    const { parts, drawnIn, toIcon, free, wordsIn } = this
    const w = this.page.clientWidth
    const h = this.page.clientHeight
    const dockShade = smooth(0.3, 0.7, (this.clock - TUNE.CAT_AT) / TUNE.CAT_RISE_MS)
    const space = {
      w,
      h,
      dock: this.stage?.dock,
      dockShade,
      centre: { x: w / 2 + this.offset.x, y: h / 2 + this.offset.y }
    }
    const at = layoutScene(space, { drawnIn, toIcon, free }, this.cat?.hang() ?? 1)
    const radius = TUNE.RADIUS * at.drawn
    this.light?.draw(this.clock, 1 - at.drawn)
    fade(parts.light, this.light ? 1 : 0)
    const dark = this.stage
      ? this.stage.warp
        ? 0
        : openingDim(this.clock)
      : Math.max(openingDim(this.clock), SCRIM * wordsIn)
    parts.scrim.style.backgroundColor = `rgb(0 0 0 / ${dark})`
    place(parts.card, at.card, radius)
    place(parts.lift, at.card, radius)
    fade(parts.lift, wordsIn)
    fade(parts.ground, groundIn(drawnIn))
    fade(parts.rim, wordsIn)
    this.cat?.sinkLedge(at.sunk)
    if (this.stage) {
      const { x, y, w, h } = at.card
      this.stage.report([
        x,
        y,
        w,
        h,
        radius,
        at.drawn,
        at.cat.w * 0.86,
        dockShade * (1 - smooth(0, 0.3, at.drawn))
      ])
    }

    const onHero = wordsIn * (1 - smooth(0, 0.6, toIcon))
    parts.sky.style.height = `${at.sky}px`
    fade(parts.skyShade, onHero)
    fade(parts.haze, Math.max(onHero, 0.5 * smooth(0.3, 1, free)))

    const beside = 1 - smooth(0, 0.5, free)
    const there = smooth(0.45, 1, toIcon)
    fade(parts.from, there * beside)
    fade(parts.way, smooth(0.6, 1, toIcon) * beside)
    parts.from.style.left = `${at.fromX}px`
    // The tile's own foot, without the room the toes have under it.
    const roomH = mix(92, 128, 1 - (1 - free) * (1 - free)) - at.room.y
    place(parts.room, { ...at.room, h: roomH }, at.room.radius)
    fade(parts.room, there)
    fade(parts.roomEdge, 1 - smooth(0.3, 0.9, free))
    fade(parts.roomShade, smooth(0.5, 1, free))

    place(parts.hold, at.cut, at.cut.radius)
    // Drawn at the size it rests at: the picture is only scaled on the way.
    const base = this.settled
      ? TUNE.CAT_W
      : layoutScene(space, { drawnIn: 0, toIcon: 0, free: 0 }).cat.w
    parts.cat.style.width = `${base}px`
    parts.cat.style.transform = `translate(${at.cat.x - at.cut.x}px, ${at.cat.y - at.cut.y}px) scale(${at.cat.w / base})`
    fade(parts.cat, this.catIn && this.catShown ? 1 : 0)

    fade(parts.hero, 1 - smooth(0, 0.3, toIcon))
    parts.hero.style.visibility = toIcon < 0.3 && this.settled ? 'visible' : 'hidden'
    for (const [nth, name] of HERO_WORDS.entries()) {
      const by = (this.entered * TUNE.ENTER_MS - nth * TUNE.ENTER_GAP) / TUNE.ENTER_EACH
      const come = settleSpring(by, 7)
      fade(parts[name], smooth(0, 0.6, come))
      parts[name].style.transform = this.options.still
        ? 'none'
        : `translateY(${TUNE.ENTER_RISE * (1 - come)}px)`
    }
    fade(parts.steps, smooth(0.3, 1, toIcon))
    parts.steps.style.visibility = toIcon > 0.3 ? 'visible' : 'hidden'
    // The press that was on Welcome's button must not land on what comes up under it.
    parts.steps.style.pointerEvents = toIcon >= 0.98 ? 'auto' : 'none'
  }

  dispose(): void {
    this.runs.stop()
    this.light?.dispose()
    this.cat = this.light = null
  }
}
