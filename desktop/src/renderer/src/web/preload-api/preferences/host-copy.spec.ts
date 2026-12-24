// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/murcott-profiles/constants'
import {
  flushHostCopy,
  HOST_LAUNCH_SETTING_KEYS,
  installHostCopy,
  uninstallHostCopyForTests
} from './host-copy'

type Load = { known: boolean; settings: object; ui: object; items: Record<string, string> }
const EMPTY: Load = { known: false, settings: {}, ui: {}, items: {} }
const SETTINGS = 'murcott.web.settings.v1'
const UI = 'murcott.web.ui.v1'

function host(load: Load, save = vi.fn().mockResolvedValue({ saved: true })) {
  const problems: unknown[] = []
  const call = vi.fn((method: string, params?: unknown) =>
    method === 'preferences.load' ? Promise.resolve(load) : save(params)
  )
  return { save, problems, open: () => installHostCopy(call as never, (error) => problems.push(error)) }
}
const read = (key: string) => JSON.parse(localStorage.getItem(key) ?? 'null')

// happy-dom hands its storage methods another `this` than a browser does.
class BrowserStorage {
  private readonly kept = new Map<string, string>()
  get length(): number {
    return this.kept.size
  }
  key(index: number): string | null {
    return [...this.kept.keys()][index] ?? null
  }
  getItem(key: string): string | null {
    return this.kept.get(key) ?? null
  }
  setItem(key: string, value: string): void {
    this.kept.set(key, value)
  }
  removeItem(key: string): void {
    this.kept.delete(key)
  }
}

beforeEach(() => {
  vi.stubGlobal('Storage', BrowserStorage)
  for (const name of ['localStorage', 'sessionStorage']) {
    vi.stubGlobal(name, new BrowserStorage())
  }
})
afterEach(() => {
  uninstallHostCopyForTests()
  vi.unstubAllGlobals()
})

test('a page on a new port starts from what the host kept, with the defaults filled in', async () => {
  localStorage.setItem('murcott.bots.panelClosed', 'left over')
  localStorage.setItem('murcott.web.runtimeEnvironment.v1', 'this window')
  const { open, save } = host({
    known: true,
    settings: { theme: 'dark', terminalFontSize: 19 },
    ui: { sidebarWidth: 333 },
    items: { 'murcott.web.keybindings.v1': '{"version":1}' }
  })
  await open()
  expect(read(SETTINGS)).toEqual({
    ...JSON.parse(JSON.stringify(getDefaultSettings('~'))),
    theme: 'dark',
    terminalFontSize: 19
  })
  expect(read(UI)).toEqual({ sidebarWidth: 333 })
  expect(localStorage.getItem('murcott.web.keybindings.v1')).toBe('{"version":1}')
  expect(localStorage.getItem('murcott.bots.panelClosed')).toBeNull()
  expect(localStorage.getItem('murcott.web.runtimeEnvironment.v1')).toBe('this window')
  await flushHostCopy()
  expect(save).not.toHaveBeenCalled()
})

test('a host that knows nothing yet is given what this browser already had', async () => {
  localStorage.setItem(SETTINGS, JSON.stringify({ ...getDefaultSettings('~'), theme: 'dark' }))
  localStorage.setItem(UI, JSON.stringify({ sidebarWidth: 200 }))
  localStorage.setItem('murcott.web.githubCache.v1', '{}')
  const { open, save } = host(EMPTY)
  await open()
  await flushHostCopy()
  expect(save).toHaveBeenCalledWith({
    settings: { set: { theme: 'dark' }, unset: [] },
    ui: { set: { sidebarWidth: 200 }, unset: [] },
    items: {}
  })
})

test('only what changed is sent, and never what the host decides or a secret of this window', async () => {
  const { open, save } = host({ ...EMPTY, known: true, settings: { theme: 'dark' }, ui: { sortBy: 'name' } })
  await open()
  const next = { ...read(SETTINGS), terminalFontSize: 20, workspaceDir: '/elsewhere' }
  for (const key of HOST_LAUNCH_SETTING_KEYS) next[key] = 'changed'
  localStorage.setItem(SETTINGS, JSON.stringify(next))
  localStorage.setItem(UI, JSON.stringify({ sidebarWidth: 1 }))
  localStorage.setItem('murcott.web.runtimeEnvironment.v1', 'token')
  localStorage.setItem('murcott:nativeChatComposerDraft:v1:x', 'half a sentence')
  localStorage.setItem('murcott.web.keybindings.v1', 'a')
  localStorage.setItem('murcott.x', 'b')
  localStorage.removeItem('murcott.x')
  sessionStorage.setItem('murcott.y', 'c')
  await flushHostCopy()
  expect(save.mock.calls).toEqual([
    [
      {
        settings: { set: { terminalFontSize: 20 }, unset: [] },
        ui: { set: { sidebarWidth: 1 }, unset: ['sortBy'] },
        items: { 'murcott.web.keybindings.v1': 'a', 'murcott.x': null }
      }
    ]
  ])
})

test('a change the host did not keep is an error for the one who made it, and is sent again', async () => {
  const save = vi.fn().mockRejectedValueOnce(new Error('disk full')).mockResolvedValue({ saved: true })
  const { open, problems } = host({ ...EMPTY, known: true, settings: { theme: 'dark' } }, save)
  await open()
  localStorage.setItem(SETTINGS, JSON.stringify({ ...read(SETTINGS), theme: 'light' }))
  await expect(flushHostCopy()).rejects.toThrow('disk full')
  expect(problems).toHaveLength(1)
  await flushHostCopy()
  expect(save.mock.calls[1]![0].settings.set).toEqual({ theme: 'light' })
})

test('a host that cannot be read is not overwritten', async () => {
  localStorage.setItem(SETTINGS, JSON.stringify({ theme: 'dark' }))
  const save = vi.fn()
  const problems: unknown[] = []
  await installHostCopy(
    ((method: string) =>
      method === 'preferences.load' ? Promise.reject(new Error('gone')) : save()) as never,
    (error) => problems.push(error)
  )
  expect(problems).toHaveLength(1)
  localStorage.setItem(UI, '{}')
  await expect(flushHostCopy()).rejects.toThrow()
  expect(save).not.toHaveBeenCalled()
  expect(read(SETTINGS)).toEqual({ theme: 'dark' })
})
