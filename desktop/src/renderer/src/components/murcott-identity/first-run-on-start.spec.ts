// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const open = vi.hoisted(() => vi.fn())
vi.mock('./open-first-run', () => ({ openFirstRun: open }))
const firstRun = { due: true, claim: vi.fn<() => Promise<boolean>>(), cardShown: vi.fn() }

beforeEach(() => {
  vi.resetModules()
  open.mockClear()
  firstRun.due = true
  firstRun.claim.mockReset().mockResolvedValue(true)
  vi.stubGlobal('murcottWindow', { firstRun })
  document.body.innerHTML = '<div id="root"></div>'
})
afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

async function start(): Promise<() => void> {
  const { startFirstRun } = await import('./first-run-on-start')
  startFirstRun()
  return startFirstRun
}
async function flush(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, 0))
  await vi.dynamicImportSettled()
}

it('waits for app content, not the waking placeholder, and claims once', async () => {
  const again = await start()
  expect(firstRun.claim).not.toHaveBeenCalled()
  const root = document.getElementById('root')!
  root.innerHTML = '<div data-local-waking></div>'
  await flush()
  expect(firstRun.claim).not.toHaveBeenCalled()
  root.innerHTML = '<main>App</main>'
  await flush()
  expect(firstRun.claim).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledOnce()
  again()
  root.append(document.createElement('aside'))
  await flush()
  expect(firstRun.claim).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledOnce()
})

it('opens when the app was already drawn', async () => {
  document.getElementById('root')!.innerHTML = '<main>App</main>'
  await start()
  await flush()
  expect(firstRun.claim).toHaveBeenCalledOnce()
  expect(open).toHaveBeenCalledOnce()
})

it.each(['false', 'error', 'not due', 'no bridge'])('stays quiet on %s', async mode => {
  document.getElementById('root')!.innerHTML = '<main>App</main>'
  if (mode === 'false') firstRun.claim.mockResolvedValue(false)
  if (mode === 'error') firstRun.claim.mockRejectedValue(new Error('no renderer'))
  if (mode === 'not due') firstRun.due = false
  if (mode === 'no bridge') vi.stubGlobal('murcottWindow', undefined)
  await start()
  await flush()
  expect(open).not.toHaveBeenCalled()
  expect(firstRun.claim).toHaveBeenCalledTimes(mode === 'false' || mode === 'error' ? 1 : 0)
})
