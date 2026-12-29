// @vitest-environment happy-dom
import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import { SparsePresetSettingsSection } from './SparsePresetSettingsSection'

it('offers no editor even when the project subpage mounts the section directly', () => {
  const view = render(<SparsePresetSettingsSection repoId="harbor" />)
  expect(view.container.childElementCount).toBe(0)
  view.unmount()
})
