// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FirstRun } from './FirstRun'

// The app's store pulls in the whole renderer; the page reads one list from it.
vi.mock('@/store/use-app-store-keys', () => ({ useAppStoreKey: () => [] }))
vi.mock('@/store/actions', () => ({ appStoreActions: { openModal: vi.fn() } }))
vi.mock('@/web/runtime/client/local-response-sources', () => ({
  localResponseSources: () => [{ method: 'preflight.detectAgents', latest: 'real' }]
}))

const FRAME = 16
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>
let asked: string[]
const onClose = vi.fn()

// happy-dom has no WebGL2, so the page here is the one without a cat.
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
  onClose.mockClear()
  asked = []
  const api = new Proxy(
    {},
    {
      get: (_, area: string) =>
        new Proxy(
          {},
          {
            get: (_area, method: string) => () => {
              asked.push(`${area}.${method}`)
              return Promise.resolve(['claude'])
            }
          }
        )
    }
  )
  vi.stubGlobal('api', api)
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

const pass = (ms: number): Promise<void> =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms)
  })
const part = (name: string): HTMLElement =>
  container.querySelector<HTMLElement>(`[data-part="${name}"]`)!
const title = (): string => container.querySelector('[data-part="steps"] h2')!.textContent
async function press(name: string): Promise<void> {
  const button = [...container.querySelectorAll('button')].find(
    (each) =>
      (each.getAttribute('aria-label') ?? each.textContent) === name && !each.closest('[inert]')
  )
  expect(button, name).toBeDefined()
  act(() => button!.click())
  await pass(1500)
}

it('without WebGL2, plays the opening and goes through the four cards, back, and skipping', async () => {
  act(() => root.render(<FirstRun onClose={onClose} />))
  await pass(FRAME)
  expect(part('hero').inert).toBe(true)
  await pass(5200)
  expect(container.querySelector('canvas')).not.toBeNull()
  expect(part('cat').style.opacity).toBe('0')
  expect(part('card').style.width).toBe('380px')
  expect(part('hero').inert).toBe(false)

  await press('Get started')
  expect(title()).toBe('Choose a project folder')
  expect(part('steps').style.pointerEvents).toBe('auto')
  await press('Skip')
  expect(title()).toBe('CLIs on this machine')
  await press('Back')
  expect(title()).toBe('Choose a project folder')
  await press('Back')
  expect(part('hero').inert).toBe(false)
  expect(part('hero').style.visibility).toBe('visible')
  await press('Get started')
  await press('Skip')
  await press('Continue')
  expect(title()).toBe('That is all')
  expect(onClose).not.toHaveBeenCalled()
  await press('Finish')
  expect(onClose).toHaveBeenCalledOnce()
})

it('asks the host only which CLIs are there, and nothing about their settings', async () => {
  act(() => root.render(<FirstRun onClose={onClose} />))
  await pass(5200)
  await press('Get started')
  await press('Skip')
  expect(asked).toEqual(['preflight.detectAgents'])
  const rows = [...container.querySelectorAll('[data-part="steps"] li')].map(
    (row) => row.textContent
  )
  expect(rows).toEqual(['Claude CodeInstalled', 'CodexNot checked yet'])
})

it('under reduced motion is the card at once, and nothing is left to move', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  act(() => root.render(<FirstRun onClose={onClose} />))
  expect(part('card').style.width).toBe('380px')
  expect(part('title').style.opacity).toBe('1')
  expect(part('title').style.transform).toBe('none')
  const frames = vi.spyOn(window, 'requestAnimationFrame')
  act(() => container.querySelector<HTMLElement>('[data-go="welcome"]')!.click())
  expect(part('steps').style.opacity).toBe('1')
  expect(frames).not.toHaveBeenCalled()
})
