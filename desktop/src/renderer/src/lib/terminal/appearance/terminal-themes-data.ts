import type { ITheme } from '@xterm/xterm'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT
} from '../../../../../shared/terminal-themes/terminal-theme-defaults'
import { parseTerminalThemeFile } from '../../../../../shared/terminal-themes/terminal-theme-file'
import {
  findTerminalThemeFile,
  getOfferedTerminalThemes,
  setFallbackTerminalThemes
} from '../../../../../shared/terminal-themes/terminal-theme-files'
import darkFile from '../../../../../../../themes/Catppuccin Mocha?raw'
import lightFile from '../../../../../../../themes/Flexoki Light?raw'

// The two defaults travel with the page, so a terminal has its colours even when the host's answer is late.
setFallbackTerminalThemes(
  [
    { name: DEFAULT_TERMINAL_THEME_DARK, text: darkFile },
    { name: DEFAULT_TERMINAL_THEME_LIGHT, text: lightFile }
  ].map(({ name, text }) => ({
    name,
    place: 'shipped',
    colors: parseTerminalThemeFile(text).colors ?? {}
  }))
)

export function getThemeNames(): string[] {
  return getOfferedTerminalThemes()
    .map((theme) => theme.name)
    .sort()
}

export function getTheme(name: string): ITheme | null {
  return findTerminalThemeFile(name)
}
