// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FirstRun } from './FirstRun'

const stage = vi.hoisted(() => ({ play: vi.fn(), end: null as (() => void) | null }))
vi.mock('./opening-stage', () => ({ playOnStage: stage.play }))
vi.mock('@/store/use-app-store-keys', () => ({ useAppStoreKey: () => [] }))
vi.mock('@/store/actions', () => ({ appStoreActions: { openModal: vi.fn() } }))
vi.mock('@/web/runtime/client/local-response-sources', () => ({
  localResponseSources: () => [{ method: 'preflight.detectAgents', latest: 'real' }]
}))

const claim = vi.fn()
const cardShown = vi.fn<() => Promise<void>>()
let container: HTMLDivElement
let root: ReturnType<typeof createRoot>

beforeEach(() => {
  cardShown.mockReset().mockResolvedValue(undefined)
  claim.mockClear()
  stage.play.mockReset().mockReturnValue(null)
  stage.end = null
  vi.stubGlobal('murcottWindow', { firstRun: { due: true, claim, cardShown } })
  vi.stubGlobal('api', { preflight: { detectAgents: async () => ['claude'] } })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
})
afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.unstubAllGlobals()
})

it('reports the card only after the stage draws in, after scene.settle', () => {
  stage.play.mockImplementation((_page, end: () => void) => {
    stage.end = end
    return () => {}
  })
  let widthAtReport: string | undefined
  cardShown.mockImplementation(async () => {
    widthAtReport = container.querySelector<HTMLElement>('[data-part="card"]')!.style.width
  })
  act(() => root.render(<FirstRun onClose={() => {}} />))
  expect(stage.play).toHaveBeenCalledOnce()
  expect(cardShown).not.toHaveBeenCalled()
  act(() => stage.end?.())
  expect(cardShown).toHaveBeenCalledOnce()
  expect(widthAtReport).toBe('380px')
  act(() => stage.end?.())
  expect(cardShown).toHaveBeenCalledOnce()
  expect(claim).not.toHaveBeenCalled()
})

it('reports immediately with reduced motion', () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  act(() => root.render(<FirstRun onClose={() => {}} />))
  expect(stage.play).not.toHaveBeenCalled()
  expect(cardShown).toHaveBeenCalledOnce()
  expect(claim).not.toHaveBeenCalled()
})

it('reports immediately where a stage is not available', () => {
  act(() => root.render(<FirstRun onClose={() => {}} />))
  expect(stage.play).toHaveBeenCalledOnce()
  expect(cardShown).toHaveBeenCalledOnce()
  expect(claim).not.toHaveBeenCalled()
})
