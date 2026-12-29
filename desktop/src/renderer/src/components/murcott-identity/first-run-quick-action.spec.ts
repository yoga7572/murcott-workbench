// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { getFirstRunQuickAction } from './first-run-quick-action'
import type { CmdJQuickActionContext } from '../cmd-j/quick-action-context'

const open = vi.hoisted(() => vi.fn())
vi.mock('./open-first-run', () => ({ openFirstRun: open }))
afterEach(() => vi.unstubAllGlobals())

it('the Meet Murcott palette action opens the replay without claiming a first run', async () => {
  const claim = vi.fn()
  vi.stubGlobal('murcottWindow', { firstRun: { due: true, claim } })
  const action = getFirstRunQuickAction()
  expect(action.id).toBe('meet-murcott')
  expect(action.title).toBe('Meet Murcott')
  expect(await action.run({} as CmdJQuickActionContext)).toEqual({ status: 'ok' })
  expect(open).toHaveBeenCalledOnce()
  expect(claim).not.toHaveBeenCalled()
})
