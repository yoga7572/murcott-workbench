import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneCwdMap } from '../layout/split/resolve-split-cwd'
import { refreshPaneLinkCwd, resolvePaneLinkCwd, withFreshPaneCwd } from './pane-link-cwd'

const { callRuntimeRpc } = vi.hoisted(() => ({ callRuntimeRpc: vi.fn() }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc }))

const source = { environmentId: 'host', terminal: 'term_1', worktreeId: 'r::/w' }
const folder = (absolutePath: string) => ({ absolutePath, exists: true, isDirectory: true })

describe('the folder a printed name is looked up in', () => {
  let map: PaneCwdMap
  beforeEach(() => {
    map = new Map()
    callRuntimeRpc.mockReset()
  })

  it('follows the terminal each time it is asked', async () => {
    callRuntimeRpc.mockResolvedValueOnce(folder('/w/src')).mockResolvedValueOnce(folder('/w/lib'))
    await refreshPaneLinkCwd(map, 1, source)
    expect(resolvePaneLinkCwd(map, 1, '/w')).toBe('/w/src')
    await refreshPaneLinkCwd(map, 1, source)
    expect(resolvePaneLinkCwd(map, 1, '/w')).toBe('/w/lib')
  })

  it('leaves a folder the shell itself reported alone, also when that comes in between', async () => {
    map.set(1, { cwd: '/w/told', confirmed: true })
    await refreshPaneLinkCwd(map, 1, source)
    expect(callRuntimeRpc).not.toHaveBeenCalled()
    callRuntimeRpc.mockImplementationOnce(async () => {
      map.set(2, { cwd: '/w/told', confirmed: true })
      return folder('/w/asked')
    })
    await refreshPaneLinkCwd(map, 2, source)
    expect(resolvePaneLinkCwd(map, 2, '/w')).toBe('/w/told')
  })

  it('keeps what it knew when the host does not answer or knows no folder', async () => {
    map.set(1, { cwd: '/w/before', confirmed: false })
    callRuntimeRpc.mockRejectedValueOnce(new Error('gone'))
    await refreshPaneLinkCwd(map, 1, source)
    callRuntimeRpc.mockResolvedValueOnce({ absolutePath: null, exists: false, isDirectory: false })
    await refreshPaneLinkCwd(map, 1, source)
    expect(resolvePaneLinkCwd(map, 1, '/w')).toBe('/w/before')
    await refreshPaneLinkCwd(map, 3, { ...source, terminal: null })
    expect(resolvePaneLinkCwd(map, 3, '/w')).toBe('/w')
  })

  it('looks for links only once the folder is known', async () => {
    const seen: string[] = []
    const provider = withFreshPaneCwd(
      { provideLinks: () => void seen.push(resolvePaneLinkCwd(map, 1, '/w')) },
      () => refreshPaneLinkCwd(map, 1, source)
    )
    callRuntimeRpc.mockResolvedValueOnce(folder('/w/src'))
    provider.provideLinks(1, () => {})
    await vi.waitFor(() => expect(seen).toEqual(['/w/src']))
  })
})
