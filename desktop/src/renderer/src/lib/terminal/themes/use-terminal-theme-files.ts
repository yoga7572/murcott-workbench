import { useEffect, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store/index'
import type { TerminalThemeFiles } from '../../../../../shared/terminal-themes/terminal-theme-file'
import {
  getTerminalThemeFiles,
  subscribeToTerminalThemeFiles
} from '../../../../../shared/terminal-themes/terminal-theme-files'
import { refreshTerminalThemeFiles } from './terminal-theme-source'

export function useTerminalThemeFiles(): TerminalThemeFiles {
  return useSyncExternalStore(subscribeToTerminalThemeFiles, getTerminalThemeFiles)
}

async function readAgain(): Promise<void> {
  if (await refreshTerminalThemeFiles()) {
    // Everything drawn in a terminal's colours follows the settings; a new object makes all of it,
    // open terminals too, look the theme up again.
    useAppStore.setState(({ settings }) => (settings ? { settings: { ...settings } } : {}))
  }
}

/** Reads the theme folders when a list of them opens, and when the person comes back to the window. */
export function useFreshTerminalThemeFiles(): TerminalThemeFiles {
  useEffect(() => {
    const again = (): void => void readAgain()
    again()
    window.addEventListener('focus', again)
    return () => window.removeEventListener('focus', again)
  }, [])
  return useTerminalThemeFiles()
}
