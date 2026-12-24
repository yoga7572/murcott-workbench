import { afterEach, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../../shared/murcott-profiles/constants'
import { normalizeTerminalThemeFiles } from '../../../../../shared/terminal-themes/terminal-theme-file'
import { setTerminalThemeFiles } from '../../../../../shared/terminal-themes/terminal-theme-files'
import {
  installTerminalThemeSource,
  refreshTerminalThemeFiles
} from '../themes/terminal-theme-source'
import {
  getAvailableTerminalThemeOptions,
  resolveEffectiveTerminalAppearance,
  shownTerminalThemeSelection
} from './terminal-theme'

const NOTHING = { themes: [], unreadable: [], folder: null }
const ANSI = 'black red green yellow blue magenta cyan white'.split(' ')
const colors = (background: string) => ({
  background,
  foreground: '#010203',
  ...Object.fromEntries(
    ANSI.flatMap((name) => [
      [name, '#0a0a0a'],
      [`bright${name[0]!.toUpperCase()}${name.slice(1)}`, '#0b0b0b']
    ])
  )
})
const host = (...themes: [name: string, place: string, background: string][]) => ({
  themes: themes.map(([name, place, background]) => ({ name, place, colors: colors(background) })),
  unreadable: [],
  folder: '/state/themes'
})
const settings = getDefaultSettings('~')
const drawn = (change: Partial<typeof settings>, prefersDark: boolean) =>
  resolveEffectiveTerminalAppearance({ ...settings, ...change }, prefersDark, null).theme

afterEach(() => void setTerminalThemeFiles(NOTHING))

it('draws Flexoki Light and Catppuccin Mocha, by the window, before the person chose anything', () => {
  // These two come with the page, so this holds even when the host has not answered.
  const light = drawn({}, false)
  expect([light?.background, light?.foreground, light?.red, light?.brightWhite]).toEqual([
    '#fffcf0',
    '#403e3c',
    '#af3029',
    '#100f0f'
  ])
  const dark = drawn({}, true)
  expect([dark?.background, dark?.foreground, dark?.red, dark?.brightWhite]).toEqual([
    '#1e1e2e',
    '#cdd6f4',
    '#f38ba8',
    '#a6adc8'
  ])
  expect(drawn({ theme: 'light' }, true)?.background).toBe('#fffcf0')
  expect(drawn({ theme: 'dark' }, false)?.background).toBe('#1e1e2e')
})

it('takes one theme for light and one for dark from the host files', () => {
  setTerminalThemeFiles(
    normalizeTerminalThemeFiles(host(['Paper', 'shipped', '#fafafa'], ['Ink', 'own', '#050505']))
  )
  const chosen = { terminalThemeLight: 'Paper', terminalThemeDark: 'Ink' }
  expect(drawn(chosen, false)?.background).toBe('#fafafa')
  expect(drawn(chosen, true)?.background).toBe('#050505')
})

it('goes back to the default for a name no file has, and shows the default as the one chosen', () => {
  setTerminalThemeFiles(normalizeTerminalThemeFiles(host(['Paper', 'shipped', '#fafafa'])))
  const kept = { terminalThemeLight: 'Builtin Tango Light', terminalThemeDark: 'Tokyo Night' }
  expect(drawn(kept, false)?.background).toBe('#fffcf0')
  expect(drawn(kept, true)?.background).toBe('#1e1e2e')
  const options = getAvailableTerminalThemeOptions(settings)
  expect(shownTerminalThemeSelection('Builtin Tango Light', options, 'light')).toBe('Flexoki Light')
  expect(shownTerminalThemeSelection('Tokyo Night', options, 'dark')).toBe('Catppuccin Mocha')
  expect(shownTerminalThemeSelection('Paper', options, 'dark')).toBe('Paper')
})

it('offers what the host has in its two folders and nothing else', () => {
  setTerminalThemeFiles(
    normalizeTerminalThemeFiles(host(['Paper', 'shipped', '#fafafa'], ['Ink', 'own', '#050505']))
  )
  expect(
    getAvailableTerminalThemeOptions(settings).map(({ value, group, mode }) => [value, group, mode])
  ).toEqual([
    ['Ink', 'own', 'dark'],
    ['Paper', 'built-in', 'light']
  ])
})

it('keeps what it had when the host cannot be asked, and says when a folder changed', async () => {
  const answers: unknown[] = [host(['Ink', 'own', '#050505']), host(['Ink', 'own', '#050505'])]
  await installTerminalThemeSource((async () => {
    if (answers.length === 0) {
      throw new Error('gone')
    }
    return answers.shift()
  }) as never)
  expect(drawn({ terminalThemeDark: 'Ink' }, true)?.background).toBe('#050505')
  expect(await refreshTerminalThemeFiles()).toBe(false)
  answers.push(host(['Ink', 'own', '#060606']))
  expect(await refreshTerminalThemeFiles()).toBe(true)
  expect(await refreshTerminalThemeFiles()).toBe(false)
  expect(drawn({ terminalThemeDark: 'Ink' }, true)?.background).toBe('#060606')
})
