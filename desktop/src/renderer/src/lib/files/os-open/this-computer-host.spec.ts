import { expect, it } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { getExternalEditorOpenCapability } from './external-editor-open-capability'
import { isLocalPathOpenBlocked, isRevealOrEditorOpenBlocked, isSystemOpenBlocked } from './local-path-open-guard'
import { THIS_COMPUTER_ENVIRONMENT_ID } from './this-computer-host'

it("the window's own host may use Finder and the editor; a server elsewhere may not", () => {
  const here = toRuntimeExecutionHostId(THIS_COMPUTER_ENVIRONMENT_ID)
  const elsewhere = toRuntimeExecutionHostId('some-server')
  expect([here, elsewhere, 'local' as const].map((owner) => isSystemOpenBlocked(owner))).toEqual([
    false,
    true,
    false
  ])
  expect(isRevealOrEditorOpenBlocked(here)).toBe(false)
  expect(isRevealOrEditorOpenBlocked(elsewhere)).toBe(true)
  expect(isLocalPathOpenBlocked(here)).toBe(true)
  const editor = (runtimeEnvironmentId: string) =>
    getExternalEditorOpenCapability({ runtimeEnvironmentId }).allowed
  expect([editor(THIS_COMPUTER_ENVIRONMENT_ID), editor('some-server')]).toEqual([true, false])
})
