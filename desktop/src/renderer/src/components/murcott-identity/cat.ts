export type CatOptions = {
  /** Hears the pointer. The cat follows it anywhere over this element. */
  surface: HTMLElement
  /** The pose it settles in, drawn once: no loop, no blinks, nothing followed. */
  still?: boolean
  /** Use the opening's fixed render target and blink timeline while the frame scales. */
  opening?: boolean
  riseMs?: number
  /** How tall the picture is for its width, where more than the toes is to be seen under the ledge. */
  aspect?: number
  /** Whether there is a cat to show: true with the first picture, false when the GPU has let go of it. */
  onShown?: (shown: boolean) => void
}

export type Cat = {
  /** Come up from under the ledge. */
  enter: () => void
  /** Be there at once, at rest. */
  settle: () => void
  dispose: () => void
  /** Whether it follows the pointer. */
  follows: (on: boolean) => void
  tuckPaws: (on: boolean) => void
  raisePaws: () => void
  holdLedge: (by: number) => void
  /** How far under the ledge the coat runs on, as a share of the picture's width. */
  sinkLedge: (by: number) => void
  hang: () => number
}

const nothing = (): void => undefined
/** What a page without WebGL2 gets: a cat that draws nothing. */
export const NO_CAT: Cat = {
  enter: nothing,
  settle: nothing,
  dispose: nothing,
  follows: nothing,
  tuckPaws: nothing,
  raisePaws: nothing,
  holdLedge: nothing,
  sinkLedge: nothing,
  hang: () => 1
}
