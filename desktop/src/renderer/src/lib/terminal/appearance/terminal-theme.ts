import './terminal-themes-data'
import { getOfferedTerminalThemes } from '../../../../../shared/terminal-themes/terminal-theme-files'
import {
  inferTerminalThemeMode,
  makeCustomTerminalThemeSelection,
  normalizeTerminalCustomThemes,
  terminalCustomThemeToXtermTheme
} from '../../../../../shared/terminal-themes/terminal-custom-themes'
import type { TerminalThemeFiles } from '../../../../../shared/terminal-themes/terminal-theme-file'
import type { TerminalCustomTheme } from '../../../../../shared/terminal-themes/terminal-custom-themes'
import {
  DEFAULT_TERMINAL_THEME_DARK,
  DEFAULT_TERMINAL_THEME_LIGHT,
  resolveTerminalPalette
} from '../../../../../shared/terminal-themes/terminal-theme-selection'
import type { TerminalPaletteSettings } from '../../../../../shared/terminal-themes/terminal-theme-selection'
import {
  disambiguatedContentPluginNames,
  disambiguatedPluginContentLabels
} from '../../../components/plugins/presentation/plugin-name-disambiguation'
import type { ITheme } from '@xterm/xterm'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { PluginTerminalThemeRegistration } from '../../../../../shared/plugins/artifacts/plugin-terminal-theme-artifact'
import type { Translate } from '../../../i18n/use-translate'
import { getForcedColorsPalette } from '@/hooks/theme/use-forced-colors-palette'
import {
  FORCED_COLORS_MINIMUM_CONTRAST_RATIO,
  withForcedColors,
  type ForcedColorsPalette
} from './forced-colors-terminal-theme'
import { resolveTerminalMinimumContrastRatio } from '../../../../../shared/terminal-themes/terminal-contrast-correction'
import {
  MIN_TERMINAL_CONTRAST_RATIO,
  normalizeTerminalMinimumContrastRatio
} from '../../../../../shared/terminal-themes/terminal-minimum-contrast-settings'

export const DEFAULT_TERMINAL_DIVIDER_DARK = '#3f3f46'
export const DEFAULT_TERMINAL_DIVIDER_LIGHT = '#d4d4d8'

export type EffectiveTerminalAppearance = {
  mode: 'dark' | 'light'
  sourceTheme: 'system' | 'dark' | 'light'
  themeName: string
  dividerColor: string
  theme: ITheme | null
  systemPrefersDark: boolean
  forcedColors: boolean
  fromThemeFile: boolean
}

/** What decides how far xterm may lift a text colour off its background. */
export type TerminalContrastAppearance = Pick<
  EffectiveTerminalAppearance,
  'mode' | 'forcedColors' | 'fromThemeFile'
>

export type TerminalThemeOption = {
  value: string
  label: string
  /** `built-in` came with Murcott, `own` is a file in the person's themes folder. */
  group: 'built-in' | 'own' | 'imported' | 'plugin'
  sourceLabel?: string
  mode?: TerminalCustomTheme['mode']
  previewTheme: ITheme | null
}

export function getSystemPrefersDark(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true
  }
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

export function getAvailableTerminalThemeOptions(
  settings: Pick<GlobalSettings, 'terminalCustomThemes' | 'terminalPluginPalettes'>,
  pluginThemes: readonly PluginTerminalThemeRegistration[] = [],
  t?: Translate,
  files?: TerminalThemeFiles
): TerminalThemeOption[] {
  const fileOptions = getOfferedTerminalThemes(files)
    .toSorted((a, b) => a.name.localeCompare(b.name))
    .map(({ name, place, colors }) => ({
      value: name,
      label: name,
      group: place === 'own' ? ('own' as const) : ('built-in' as const),
      mode: inferTerminalThemeMode(colors.background),
      previewTheme: colors
    }))
  const customOptions = normalizeTerminalCustomThemes(settings.terminalCustomThemes).map(
    (theme) => ({
      value: makeCustomTerminalThemeSelection(theme.id),
      label: theme.name,
      group: 'imported' as const,
      sourceLabel:
        theme.source === 'warp' ? 'Warp' : theme.source === 'ghostty' ? 'Ghostty' : 'Manual',
      mode: theme.mode,
      previewTheme: terminalCustomThemeToXtermTheme(theme)
    })
  )
  const labels = disambiguatedPluginContentLabels(
    pluginThemes,
    [...fileOptions, ...customOptions].map((option) => option.label),
    t
  )
  const pluginNames = disambiguatedContentPluginNames(pluginThemes, t)
  const pluginOptions = pluginThemes.map((theme) => ({
    value: theme.id,
    label: labels.get(theme.id) ?? theme.label,
    group: 'plugin' as const,
    sourceLabel: pluginNames.get(theme.pluginKey) ?? theme.pluginName,
    mode: theme.mode,
    previewTheme: theme.terminal
  }))
  return [...fileOptions, ...customOptions, ...pluginOptions]
}

/**
 * The option a slot's picker shows as chosen: what the terminals are drawn with. A name no file has,
 * such as one from an earlier release, is drawn as the default. The choice itself stays as it was made,
 * so a file that comes back is used again.
 */
export function shownTerminalThemeSelection(
  selection: string,
  options: readonly TerminalThemeOption[],
  slot: 'dark' | 'light'
): string {
  return selection.startsWith('plugin:') || options.some(({ value }) => value === selection)
    ? selection
    : slot === 'dark'
      ? DEFAULT_TERMINAL_THEME_DARK
      : DEFAULT_TERMINAL_THEME_LIGHT
}

export function resolveEffectiveTerminalAppearance(
  settings: Pick<
    GlobalSettings,
    | 'theme'
    | 'terminalThemeDark'
    | 'terminalDividerColorDark'
    | 'terminalUseSeparateLightTheme'
    | 'terminalThemeLight'
    | 'terminalCustomThemes'
    | 'terminalPluginPalettes'
    | 'terminalDividerColorLight'
  > &
    TerminalPaletteSettings,
  systemPrefersDark = getSystemPrefersDark(),
  forcedColors: ForcedColorsPalette | null = getForcedColorsPalette()
): EffectiveTerminalAppearance {
  // Why: forced colors pick the mode from the OS canvas and drop plugin palettes; ANSI stays.
  const { mode, useLightVariant, themeName, theme, fromThemeFile } = resolveTerminalPalette(
    forcedColors
      ? {
          ...settings,
          theme: forcedColors.dark ? 'dark' : 'light',
          terminalPluginPalettes: []
        }
      : settings,
    systemPrefersDark
  )
  const dividerColor = useLightVariant
    ? validDividerColor(settings.terminalDividerColorLight, DEFAULT_TERMINAL_DIVIDER_LIGHT)
    : validDividerColor(settings.terminalDividerColorDark, DEFAULT_TERMINAL_DIVIDER_DARK)

  return {
    mode,
    sourceTheme: settings.theme,
    themeName,
    dividerColor,
    theme: forcedColors ? withForcedColors(theme, forcedColors) : theme,
    systemPrefersDark,
    forcedColors: forcedColors !== null,
    fromThemeFile
  }
}

/** Without a setting a theme file is drawn in its own colours; other palettes keep the automatic floor. */
export function resolveAppearanceMinimumContrastRatio(
  appearance: TerminalContrastAppearance,
  background: string | undefined,
  override: unknown
): number {
  if (appearance.forcedColors) {
    return FORCED_COLORS_MINIMUM_CONTRAST_RATIO
  }
  return appearance.fromThemeFile
    ? (normalizeTerminalMinimumContrastRatio(override) ?? MIN_TERMINAL_CONTRAST_RATIO)
    : resolveTerminalMinimumContrastRatio(background, appearance.mode, override)
}

type TerminalOpacitySettings = Pick<
  GlobalSettings,
  | 'terminalBackgroundOpacity'
  | 'terminalCursorOpacity'
  | 'terminalActivePaneOpacity'
  | 'terminalInactivePaneOpacity'
>

// Why undefined: the theme keeps its opaque hex colors, which the contrast gate measures against.
const FORCED_COLORS_OPAQUE_TERMINAL: TerminalOpacitySettings = {
  terminalBackgroundOpacity: undefined,
  terminalCursorOpacity: undefined,
  terminalActivePaneOpacity: 1,
  terminalInactivePaneOpacity: 1
}

/** Forced colors paint opaque OS colors, so terminal translucency and pane dimming are off meanwhile. */
export function terminalSettingsUnderForcedColors<T extends TerminalOpacitySettings>(
  settings: T,
  appearance: Pick<EffectiveTerminalAppearance, 'forcedColors'>
): T {
  return appearance.forcedColors ? { ...settings, ...FORCED_COLORS_OPAQUE_TERMINAL } : settings
}

export function normalizeColor(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim()
  if (!trimmed) {
    return fallback
  }
  return trimmed
}

const HEX_COLOR_RE = /^#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i

/** A divider color CSS can paint, else the mode default; an invalid one (a half-typed `#f`) would drop the line. */
function validDividerColor(value: string | undefined, fallback: string): string {
  const color = normalizeColor(value, fallback)
  const valid =
    typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
      ? CSS.supports('color', color)
      : HEX_COLOR_RE.test(color)
  return valid ? color : fallback
}

export function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function resolvePaneStyleOptions(
  settings: Pick<
    GlobalSettings,
    | 'terminalInactivePaneOpacity'
    | 'terminalActivePaneOpacity'
    | 'terminalPaneOpacityTransitionMs'
    | 'terminalDividerThicknessPx'
    | 'terminalFocusFollowsMouse'
  >
) {
  return {
    inactivePaneOpacity: clampNumber(settings.terminalInactivePaneOpacity, 0, 1),
    activePaneOpacity: clampNumber(settings.terminalActivePaneOpacity, 0, 1),
    opacityTransitionMs: clampNumber(settings.terminalPaneOpacityTransitionMs, 0, 5000),
    dividerThicknessPx: clampNumber(settings.terminalDividerThicknessPx, 1, 32),
    // Why no clamping: boolean pass-through. Both true and false are valid.
    focusFollowsMouse: settings.terminalFocusFollowsMouse
  }
}
