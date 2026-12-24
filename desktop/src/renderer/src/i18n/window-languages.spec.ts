// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { resolveRendererUiLocale } from '../../../shared/i18n/ui-locale'

// Chromium's answer differs from macOS's in each case, so it shows which of the two was followed.
beforeEach(() => {
  vi.resetModules()
  vi.stubGlobal('navigator', { language: 'fr', languages: ['fr'] })
})
afterEach(() => vi.unstubAllGlobals())

it.each([
  [['zh-Hant-TW', 'en-TW'], 'zh-Hant'],
  [['zh-Hans-TW', 'zh-Hant-TW', 'en-TW'], 'zh'],
  [['en-TW', 'zh-Hant-TW'], 'en'],
  [undefined, 'fr']
])('follows the languages the window was told, %s', async (languages, locale) => {
  vi.stubGlobal('murcottWindow', languages && { languages })
  const { initializeLanguageDetection } = await import('./language-readiness')
  const shared = await import('../../../shared/i18n/ui-locale')
  expect((await initializeLanguageDetection()).locale).toBe(locale)
  expect(shared.resolveRendererUiLocale('system')).toBe(locale)
})

it('leaves a chosen language alone', () => {
  expect(resolveRendererUiLocale('en')).toBe('en')
  expect(resolveRendererUiLocale('zh-Hant')).toBe('zh-Hant')
})
