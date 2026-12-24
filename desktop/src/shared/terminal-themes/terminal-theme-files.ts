import type { TerminalColorOverrides } from './terminal-color-overrides'
import type { TerminalThemeFile, TerminalThemeFiles } from './terminal-theme-file'

// The themes that can be picked by name. They are files the host reads; this holds its last answer.
let files: TerminalThemeFiles = { themes: [], unreadable: [], folder: null }
let byName = new Map<string, TerminalColorOverrides>()
// Used only for a name the answer does not have, so that a terminal is never without its default.
let fallbacks: readonly TerminalThemeFile[] = []
const listeners = new Set<() => void>()

export const getTerminalThemeFiles = (): TerminalThemeFiles => files

export function findTerminalThemeFile(name: string): TerminalColorOverrides | null {
  return byName.get(name) ?? fallbacks.find((theme) => theme.name === name)?.colors ?? null
}

/** Whether these are the colours of a theme file, rather than of an imported or a plugin's theme. */
export const isTerminalThemeFilePalette = (colors: TerminalColorOverrides): boolean =>
  [...files.themes, ...fallbacks].some((theme) => theme.colors === colors)

/** Takes over an answer of the host. False when it says what the last one said. */
export function setTerminalThemeFiles(next: TerminalThemeFiles): boolean {
  if (JSON.stringify(next) === JSON.stringify(files)) {
    return false
  }
  files = next
  byName = new Map(next.themes.map((theme) => [theme.name, theme.colors]))
  for (const listener of listeners) {
    listener()
  }
  return true
}

export function setFallbackTerminalThemes(themes: readonly TerminalThemeFile[]): void {
  fallbacks = themes
}

/** What to offer: the host's files, or the fallbacks while it has not answered. */
export const getOfferedTerminalThemes = ({
  themes
}: TerminalThemeFiles = files): readonly TerminalThemeFile[] =>
  themes.length > 0 ? themes : fallbacks

export function subscribeToTerminalThemeFiles(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
