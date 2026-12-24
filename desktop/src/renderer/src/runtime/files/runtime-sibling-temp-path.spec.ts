import { expect, it } from 'vitest'
import { runtimeSiblingTempPath } from './runtime-sibling-temp-path'

it('keeps temp names short and in the destination directory for long names', () => {
  const longName = `${'雪'.repeat(83)}.bin`
  expect(runtimeSiblingTempPath(`docs\\${longName}`, 'save')).toMatch(
    /^docs\/\.murcott-save-[\w-]+$/
  )
  expect(runtimeSiblingTempPath(longName, 'upload')).toMatch(/^\.murcott-upload-[\w-]+$/)
})
