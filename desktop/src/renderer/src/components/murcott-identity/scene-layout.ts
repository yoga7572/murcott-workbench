// From github.com/AFK-surf/zan at 6fd327faec4fa6beaadf3aa7e13a05df7b8f32b7,
// ui/packages/zan_shell/src/onboarding.pion
// MIT License
// Copyright (c) 2026 AFK-surf contributors
// The full text is in THIRD_PARTY.md.
import { mix, settleSpring, smooth, TUNE } from './opening-tune'

/** The card on Welcome and on the steps after it, in pixels. */
const HERO = { w: 380, h: 520, top: 216 }
const STEP = { w: 380, h: 640, banner: 128 }
export const TILE = { size: 64, gap: 56, top: 28, radius: 64 * 0.225 }
/** How wide the cat is in the banner when it has it to itself. */
const FREE_W = 150
/** The paws rest this far down the picture, as a share of its width. */
const PAWS_AT = 0.7955
/** How far above a dock's edge the paws rest, so that only the toes come over it. */
const DOCK_LIFT = 30

export type Rect = { x: number; y: number; w: number; h: number }

/** What the scene moves. Each is laid from the card's corner, but `scrim`, `light`, `card` and `lift`, from the page's. */
export const SCENE_PARTS = [
  'scrim',
  'light',
  'lift',
  'card',
  'ground',
  'sky',
  'skyShade',
  'haze',
  'from',
  'way',
  'room',
  'roomEdge',
  'roomShade',
  'hold',
  'cat',
  'hero',
  'title',
  'line',
  'go',
  'steps',
  'rim'
] as const
export type ScenePart = (typeof SCENE_PARTS)[number]
export type SceneParts = Record<ScenePart, HTMLElement>

/** Where the scene is, each 0..1. */
export type SceneState = {
  /** Drawn in from the whole window to the card. */
  drawnIn: number
  /** Gone from Welcome to the steps. */
  toIcon: number
  /** The banner given back to the cat alone. */
  free: number
}

export type SceneSpace = {
  w: number
  h: number
  /** Where the card's middle comes to be; the middle of the space unless the card belongs to a window in it. */
  centre?: { x: number; y: number }
  /** How tall the dock along the foot is. */
  dock?: number
  /** How far the coat still runs on under the dock's edge, 0..1. */
  dockShade?: number
}

export type SceneLayout = {
  /** How far the drawing in has sprung, 0..1. */
  drawn: number
  /** In the space; everything after it is in the card. */
  card: Rect
  sky: number
  cat: { x: number; y: number; w: number }
  /** What the cat is cut off by: wide of the whole card until it nears its tile, then the tile's outline. */
  cut: Rect & { radius: number }
  /** The room the cat has on the steps: its tile, opening out into the whole banner. */
  room: Rect & { radius: number }
  fromX: number
  /** How far the coat runs on under the ledge, as a share of the picture's width. */
  sunk: number
}

const drop = (f: number): number => 1 - (1 - f) * (1 - f)

/** `hang`: how far the toes hang over the ledge, 0..1. */
export function layoutScene(space: SceneSpace, state: SceneState, hang = 1): SceneLayout {
  const { w: spaceW, h: spaceH, dock = 0, dockShade = 1 } = space
  const { toIcon, free } = state
  const u = settleSpring(state.drawnIn, TUNE.SHRINK_SPRING)
  const cardW = mix(HERO.w, STEP.w, toIcon)
  // A window lower than the card keeps its foot, with its buttons, in view.
  const cardH = Math.min(mix(HERO.h, STEP.h, toIcon), Math.max(spaceH - 32, 360))
  const centre = space.centre ?? { x: spaceW / 2, y: spaceH / 2 }
  const w = mix(spaceW, cardW, u)
  const h = mix(spaceH, cardH, u)
  const card = {
    x: Math.floor(centre.x - cardW / 2) * u,
    y: Math.floor(centre.y - cardH / 2) * u,
    w,
    h
  }

  const first = Math.floor((STEP.w - (2 * TILE.size + TILE.gap)) / 2)
  const tileX = first + TILE.size + TILE.gap
  const big = Math.min(spaceH * TUNE.CAT_BIG, spaceW * 0.9)
  const catW = mix(
    mix(mix(big, TUNE.CAT_W, u), TILE.size * 1.19, toIcon),
    Math.min(TUNE.CAT_W, FREE_W),
    free
  )
  const catX = mix(mix(w / 2, tileX + TILE.size / 2 + 8.5, toIcon), w / 2, free)
  // The foot of the scene, and as the card draws in the foot of Welcome's sky.
  const foot = h - (HERO.h - HERO.top) * u
  const lift = dock > 0 ? (dock + DOCK_LIFT) * (1 - u) : 0
  const catFoot = mix(mix(foot - lift, TILE.top + TILE.size - 8, toIcon), STEP.banner, drop(free))

  const roomY = mix(TILE.top, 0, free)
  const toes = 26 * smooth(0.9, 1, free) * hang
  const room = {
    x: mix(tileX, 0, free),
    y: roomY,
    w: mix(TILE.size, STEP.w, free),
    h: mix(TILE.top + TILE.size, STEP.banner, drop(free)) - roomY + toes,
    radius: TILE.radius * (1 - free)
  }
  const k = smooth(0.55, 1, toIcon)
  return {
    drawn: u,
    card,
    sky: mix(foot, STEP.banner, toIcon),
    cat: { x: catX - catW / 2, y: catFoot - catW * PAWS_AT, w: catW },
    cut: {
      x: mix(-120, room.x, k),
      y: mix(-120, room.y, k),
      w: mix(w + 240, room.w, k),
      h: mix(h + 240, room.h, k),
      radius: room.radius * k
    },
    room,
    fromX: first,
    sunk:
      dock > 0
        ? ((DOCK_LIFT + 1 + (dock + 14) * (1 - dockShade)) * (1 - smooth(0, 0.3, u))) / catW
        : 0
  }
}

/** How much of the card's ground is there yet, as the scene draws in. */
export const groundIn = (drawnIn: number): number => smooth(TUNE.WHITE_FROM, TUNE.WHITE_BY, drawnIn)
