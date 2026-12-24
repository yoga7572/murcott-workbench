// @vitest-environment happy-dom
// @vitest-environment-options { "url": "http://127.0.0.1/local-index.html" }
import { expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../shared/murcott-profiles/constants'
import { getTheme } from '../lib/terminal/appearance/terminal-themes-data'
import {
  getAvailableTerminalThemeOptions,
  resolveEffectiveTerminalAppearance
} from '../lib/terminal/appearance/terminal-theme'

const chosen = {
  ...getDefaultSettings('~'),
  terminalThemeLight: 'White Plum',
  terminalThemeDark: 'Taste'
}
const PLUM = { ...getTheme('Flexoki Light'), background: '#fefefe' }
const TASTE = { ...getTheme('Catppuccin Mocha'), background: '#020202' }

const page = vi.hoisted(() => ({ calls: [] as string[], draw: (_connected: boolean): void => {} }))
vi.mock('../assets/renderer.css', () => ({}))
vi.mock('./runtime/client/web-runtime-calls', () => ({
  callRuntimeResult: async (method: string) => {
    page.calls.push(method)
    if (method !== 'terminalThemes.list') {
      throw new Error('not asked here')
    }
    return {
      themes: [
        { name: 'White Plum', place: 'own', colors: PLUM },
        { name: 'Taste', place: 'shipped', colors: TASTE }
      ],
      unreadable: [],
      folder: '/state/themes'
    }
  }
}))
vi.mock('./preload-api/preferences/host-copy', () => ({ installHostCopy: async () => {} }))
vi.mock('./web-preload-api', () => ({ installWebPreloadApi: () => {} }))
vi.mock('./window-shortcuts', () => ({ installWindowShortcuts: () => {} }))
vi.mock('./window-awake', () => ({ installWindowAwake: () => {} }))
vi.mock('../store', () => ({ useAppStore: {} }))
vi.mock('./local-root', () => ({ renderLocalRoot: (connected: boolean) => page.draw(connected) }))

it('has the host’s theme files before the page is drawn, so a kept choice is what opens', async () => {
  window.location.hash = '#t=one-start'
  const drawn = new Promise<unknown>((resolve) => {
    page.draw = (connected) =>
      resolve({
        connected,
        light: resolveEffectiveTerminalAppearance(chosen, false, null).theme?.background,
        dark: resolveEffectiveTerminalAppearance(chosen, true, null).theme?.background,
        offered: getAvailableTerminalThemeOptions(chosen).map(({ value }) => value)
      })
  })
  await import('./local-main')
  expect(await drawn).toEqual({
    connected: true,
    light: '#fefefe',
    dark: '#020202',
    offered: ['Taste', 'White Plum']
  })
  expect(page.calls).toEqual(['terminalThemes.list'])
})
