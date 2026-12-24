// @vitest-environment happy-dom
import { beforeEach, expect, it } from 'vitest'
import { SETTINGS_STORAGE_KEY } from '../web-storage'
import { getStoredSettings } from './web-preferences-store'

beforeEach(() => window.localStorage.clear())

it('is English when no language was ever chosen', () => {
  expect(getStoredSettings().uiLanguage).toBe('en')
})

it('is English when settings were saved without a language', () => {
  window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ theme: 'dark' }))
  expect(getStoredSettings().uiLanguage).toBe('en')
})

it.each(['zh-Hant', 'system'])('keeps the chosen language %s', (uiLanguage) => {
  window.localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify({ uiLanguage }))
  expect(getStoredSettings().uiLanguage).toBe(uiLanguage)
})
