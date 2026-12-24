import type { TerminalColorOverrides } from './terminal-color-overrides'
import {
  hasUsableTerminalThemeColors,
  normalizeTerminalColorOverrides,
  normalizeTerminalHexColor,
  TERMINAL_ANSI_COLOR_KEYS
} from './terminal-custom-themes'

/** What a theme file says: its colours, or which of the ones a theme cannot do without are not there. */
export type TerminalThemeFileContent =
  | { colors: TerminalColorOverrides; missing?: undefined }
  | { colors?: undefined; missing: string[] }

const COLOR_KEYS = {
  background: 'background',
  foreground: 'foreground',
  'cursor-color': 'cursor',
  'cursor-text': 'cursorAccent',
  'selection-background': 'selectionBackground',
  'selection-foreground': 'selectionForeground'
} as const satisfies Record<string, keyof TerminalColorOverrides>

const unquoted = (value: string): string => value.replace(/^"(.*)"$/, '$1').trim()

/**
 * Reads a theme in the format of the Ghostty terminal (`palette = 1=#rrggbb`, `background = …`).
 * Keys it does not know are skipped; a colour it cannot read counts as not given.
 */
export function parseTerminalThemeFile(text: string): TerminalThemeFileContent {
  const colors: TerminalColorOverrides = {}
  const put = (key: keyof TerminalColorOverrides | undefined, value: string): void => {
    const color = key && normalizeTerminalHexColor(unquoted(value))
    if (color) {
      colors[key] = color
    }
  }
  for (const raw of text.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/)) {
    const line = raw.trim()
    const equals = line.indexOf('=')
    if (line.startsWith('#') || equals < 1) {
      continue
    }
    const key = line.slice(0, equals).trim()
    const value = line.slice(equals + 1).trim()
    if (key === 'palette') {
      const entry = /^(\d{1,3})\s*=(.*)$/.exec(unquoted(value))
      put(entry ? TERMINAL_ANSI_COLOR_KEYS[Number(entry[1])] : undefined, entry?.[2] ?? '')
    } else if (Object.hasOwn(COLOR_KEYS, key)) {
      put(COLOR_KEYS[key as keyof typeof COLOR_KEYS], value)
    }
  }
  const missing = [
    ...(['background', 'foreground'] as const).filter((key) => !colors[key]),
    ...TERMINAL_ANSI_COLOR_KEYS.flatMap((key, index) => (colors[key] ? [] : `palette ${index}`))
  ]
  if (missing.length > 0) {
    return { missing }
  }
  // What a theme may leave out is drawn as Ghostty draws it: from the text and the background colour.
  return {
    colors: {
      ...colors,
      cursor: colors.cursor ?? colors.foreground,
      cursorAccent: colors.cursorAccent ?? colors.background,
      selectionBackground: colors.selectionBackground ?? colors.foreground,
      selectionForeground: colors.selectionForeground ?? colors.background
    }
  }
}

/** How many colours a theme cannot do without: background, foreground and the sixteen. */
export const TERMINAL_THEME_FILE_NEEDS = 2 + TERMINAL_ANSI_COLOR_KEYS.length

export type TerminalThemePlace = 'shipped' | 'own'
export type TerminalThemeFile = {
  name: string
  place: TerminalThemePlace
  colors: TerminalColorOverrides
}
/** A file that is in one of the two folders and is not offered. Without `missing` it could not be opened. */
export type UnreadableTerminalThemeFile = {
  file: string
  place: TerminalThemePlace
  missing?: string[]
}
export type TerminalThemeFiles = {
  themes: readonly TerminalThemeFile[]
  unreadable: readonly UnreadableTerminalThemeFile[]
  /** Where the person's own files go; null when the host keeps nothing. */
  folder: string | null
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
const placeOf = (value: unknown): TerminalThemePlace => (value === 'own' ? 'own' : 'shipped')

/** The host's answer, taken apart again: what does not hold together is left out, never thrown over. */
export function normalizeTerminalThemeFiles(value: unknown): TerminalThemeFiles {
  const answer = isRecord(value) ? value : {}
  const list = (entries: unknown): Record<string, unknown>[] =>
    Array.isArray(entries) ? entries.filter(isRecord) : []
  return {
    themes: list(answer.themes).flatMap(({ name, place, colors: given }) => {
      const colors = normalizeTerminalColorOverrides(given)
      return typeof name === 'string' && name && hasUsableTerminalThemeColors(colors)
        ? [{ name, place: placeOf(place), colors }]
        : []
    }),
    unreadable: list(answer.unreadable).flatMap(({ file, place, missing }) =>
      typeof file === 'string'
        ? [
            {
              file,
              place: placeOf(place),
              ...(Array.isArray(missing) ? { missing: missing.map(String) } : {})
            }
          ]
        : []
    ),
    folder: typeof answer.folder === 'string' ? answer.folder : null
  }
}
