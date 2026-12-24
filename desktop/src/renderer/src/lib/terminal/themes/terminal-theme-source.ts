import { normalizeTerminalThemeFiles } from '../../../../../shared/terminal-themes/terminal-theme-file'
import { setTerminalThemeFiles } from '../../../../../shared/terminal-themes/terminal-theme-files'

type Call = <T>(method: string, params?: unknown, timeoutMs?: number) => Promise<T>

let read: (() => Promise<unknown>) | null = null

/** Asks the host for its theme files, before the page is drawn. Without an answer the defaults stay. */
export async function installTerminalThemeSource(call: Call): Promise<void> {
  read = () => call('terminalThemes.list', undefined, 15_000)
  await refreshTerminalThemeFiles()
}

/** Reads the folders again. True when they hold something else than before. */
export async function refreshTerminalThemeFiles(): Promise<boolean> {
  if (!read) {
    return false
  }
  try {
    return setTerminalThemeFiles(normalizeTerminalThemeFiles(await read()))
  } catch (error) {
    console.error('The terminal themes could not be read from the host:', error)
    return false
  }
}
