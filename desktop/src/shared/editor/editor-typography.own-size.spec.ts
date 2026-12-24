// The size of files and diffs is their own: 14 until the person picks one, whatever the terminal's is.
import { expect, it } from 'vitest'
import { getDefaultSettings } from '../murcott-profiles/constants'
import { resolveEditorBaseFontSize } from './editor-typography'

it('is 14 by default and does not follow the terminal', () => {
  const settings = getDefaultSettings('/home/me')
  expect(settings.terminalFontSize).toBe(12)
  expect(resolveEditorBaseFontSize(settings)).toBe(14)
  expect(resolveEditorBaseFontSize({ ...settings, terminalFontSize: 22 })).toBe(14)
  expect(resolveEditorBaseFontSize(null)).toBe(14)
})

it('is the one the person picked', () => {
  expect(resolveEditorBaseFontSize({ ...getDefaultSettings('/home/me'), editorFontSize: 17 })).toBe(
    17
  )
})
