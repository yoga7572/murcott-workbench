// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { mountCat } from './cat-engine'
import { NO_CAT } from './cat'

const listeners = new Map<EventTarget, number>()
const live = (): number => [...listeners.values()].reduce((sum, count) => sum + count, 0)
let surface: HTMLElement
let canvas: HTMLCanvasElement
let draws: number

/** Counts what is listened to and not let go of, through either removal or an abort signal. */
function countListeners(target: EventTarget): void {
  const add = target.addEventListener.bind(target)
  listeners.set(target, 0)
  const step = (by: number): unknown => listeners.set(target, listeners.get(target)! + by)
  vi.spyOn(target, 'addEventListener').mockImplementation((type, listener, options) => {
    step(1)
    const { signal } = options as { signal: AbortSignal }
    signal.onabort = null
    AbortSignal.prototype.addEventListener.call(signal, 'abort', () => step(-1))
    add(type, listener as EventListener, options)
  })
}

const gl = (): unknown =>
  new Proxy(
    {},
    {
      get: (_, name: string) => {
        if (name === 'drawArrays') {
          return () => (draws += 1)
        }
        if (name.startsWith('get') || name.startsWith('create')) {
          return () => ({ loseContext: () => undefined })
        }
        return /^[A-Z_\d]+$/.test(name) ? 1 : () => undefined
      }
    }
  )

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'performance',
      'requestAnimationFrame',
      'cancelAnimationFrame'
    ]
  })
  draws = 0
  surface = document.createElement('div')
  canvas = document.createElement('canvas')
  surface.append(canvas)
  document.body.append(surface)
  Object.defineProperty(canvas, 'offsetWidth', { value: 250 })
  listeners.clear()
  for (const target of [surface, canvas, document, window]) {
    countListeners(target)
  }
})

afterEach(() => {
  surface.remove()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('is a cat that draws nothing, and listens to nothing, without WebGL2', () => {
  vi.spyOn(canvas, 'getContext').mockReturnValue(null)
  expect(mountCat(canvas, { surface })).toBe(NO_CAT)
  expect(live()).toBe(0)
})

it('leaves no listener, frame or timer behind', () => {
  vi.spyOn(canvas, 'getContext').mockReturnValue(gl() as never)
  const cat = mountCat(canvas, { surface })
  cat.enter()
  vi.advanceTimersByTime(300)
  surface.dispatchEvent(new PointerEvent('pointermove', { clientX: 5, clientY: 5 }))
  expect(draws).toBeGreaterThan(0)
  expect(live()).toBeGreaterThan(0)
  expect(vi.getTimerCount()).toBeGreaterThan(0)
  cat.dispose()
  expect(live()).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
  const drawn = draws
  cat.tuckPaws(true)
  surface.dispatchEvent(new PointerEvent('pointermove', { clientX: 9, clientY: 9 }))
  vi.advanceTimersByTime(10_000)
  expect(draws).toBe(drawn)
})

it('sleeps once it has settled, until the next blink', () => {
  vi.spyOn(canvas, 'getContext').mockReturnValue(gl() as never)
  vi.spyOn(Math, 'random').mockReturnValue(1)
  const cat = mountCat(canvas, { surface })
  cat.settle()
  vi.advanceTimersByTime(3000)
  const drawn = draws
  vi.advanceTimersByTime(2000)
  expect(draws).toBe(drawn)
  vi.advanceTimersByTime(400)
  expect(draws).toBeGreaterThan(drawn)
  cat.dispose()
})
