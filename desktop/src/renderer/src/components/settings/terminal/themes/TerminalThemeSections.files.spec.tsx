// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../../../../../shared/murcott-profiles/constants'
import { setTerminalThemeFiles } from '../../../../../../shared/terminal-themes/terminal-theme-files'
import { getTheme } from '@/lib/terminal/appearance/terminal-themes-data'
import { installTerminalThemeSource } from '@/lib/terminal/themes/terminal-theme-source'
import { useAppStore } from '@/store/index'
import { TerminalThemeCatalogSection } from './TerminalThemeSections'
import type { UseWarpThemeImportReturn } from './useWarpThemeImport'

vi.mock('../appearance/TerminalSettingsPreview', () => ({ TerminalSettingsPreview: () => null }))

const dark = getTheme('Catppuccin Mocha')
const light = getTheme('Flexoki Light')
const answer = {
  themes: [
    { name: 'Catppuccin Mocha', place: 'shipped', colors: dark },
    { name: 'Flexoki Light', place: 'shipped', colors: light },
    { name: 'White Plum', place: 'own', colors: light }
  ],
  unreadable: [
    { file: 'Half', place: 'own', missing: ['background', 'palette 3'] },
    { file: 'Picture', place: 'own', missing: Array.from({ length: 18 }, (_, i) => String(i)) },
    { file: 'Locked', place: 'own' }
  ],
  folder: '/state/themes'
}

afterEach(() => {
  cleanup()
  setTerminalThemeFiles({ themes: [], unreadable: [], folder: null })
})

function show(change: Partial<ReturnType<typeof getDefaultSettings>>, target: 'dark' | 'light') {
  const updateSettings = vi.fn()
  render(
    <TerminalThemeCatalogSection
      settings={{ ...getDefaultSettings('~'), ...change }}
      systemPrefersDark={false}
      updateSettings={updateSettings}
      previewFontFamily={null}
      importedHighlightSignal={0}
      warpThemes={{} as UseWarpThemeImportReturn}
      showThemeImport={false}
      preferredTarget={target}
    />
  )
  return updateSettings
}

it('lists the files of both folders, says which cannot be used, and keeps the choice for its slot', async () => {
  await installTerminalThemeSource((async () => answer) as never)
  const updateSettings = show({}, 'light')
  const picker = screen.getByRole('combobox', { name: 'Light theme' })
  expect(picker.textContent).toContain('Flexoki Light')
  expect(screen.getByText('/state/themes')).toBeTruthy()
  expect(screen.getByRole('status').textContent).toContain('Half: missing background, palette 3')
  expect(screen.getByRole('status').textContent).toContain('Picture: it has no theme colors in it')
  expect(screen.getByRole('status').textContent).toContain('Locked: it could not be opened')
  fireEvent.click(picker)
  const options = await screen.findAllByRole('option')
  expect(options.map((option) => option.textContent)).toEqual([
    'Catppuccin Mocha',
    'Flexoki Light',
    'White Plum'
  ])
  fireEvent.click(options[2]!)
  expect(updateSettings).toHaveBeenCalledWith({ terminalThemeLight: 'White Plum' })
})

it('shows the default where the settings still name a theme of an earlier release', async () => {
  await installTerminalThemeSource((async () => answer) as never)
  show({ terminalThemeDark: 'Ghostty Default Style Dark' }, 'dark')
  expect(screen.getByRole('combobox', { name: 'Dark theme' }).textContent).toContain(
    'Catppuccin Mocha'
  )
})

it('finds a file that was added meanwhile, and has open terminals look their colours up again', async () => {
  let current = answer
  await installTerminalThemeSource((async () => current) as never)
  const settings = getDefaultSettings('~')
  useAppStore.setState({ settings })
  show({}, 'light')
  await waitFor(() => expect(screen.getByRole('status')).toBeTruthy())
  expect(useAppStore.getState().settings).toBe(settings)
  current = { ...answer, unreadable: [] }
  window.dispatchEvent(new Event('focus'))
  await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
  await waitFor(() => expect(useAppStore.getState().settings).not.toBe(settings))
  expect(useAppStore.getState().settings).toEqual(settings)
})
