import { expect, it, vi } from 'vitest'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { isRemoteLoopbackHttpLink, openOwnedSystemHttpLink } from './http-link-localhost-route'

const port = vi.hoisted(() => vi.fn())
vi.mock('@/lib/workspace-ports/server-port-forward-support', () => ({
  serverForwardsWorkspacePorts: () => false,
  sshForwardsPorts: () => false,
  workspaceRunsOnServer: (_env: string, workspace: string) => workspace === 'confirmed'
}))
vi.mock('@/lib/workspace-ports/server-port-forward-open', () => ({
  openServerLoopbackInSystemBrowser: port,
  openSshLoopbackInSystemBrowser: port
}))
const url = 'http://127.0.0.1:5099/project'
const here = { kind: 'runtime', runtimeEnvironmentId: 'murcott-local' } as const

it('opens a verified local terminal link without requesting a port forward', () => {
  const open = vi.fn(async () => {})
  expect(isRemoteLoopbackHttpLink(url, here, 'confirmed')).toBe(false)
  openOwnedSystemHttpLink(url, here, 'confirmed', open)
  expect(open).toHaveBeenCalledWith(url)
})

it.each([
  [here, 'unknown'],
  [{ ...here, runtimeEnvironmentId: 'paired' }, 'confirmed'],
  [{ ...here, executionHostId: toRuntimeExecutionHostId('other') }, 'confirmed'],
  [{ kind: 'ssh', connectionId: 'peer' } as const, 'confirmed']
] as const)('preserves remote handling for %j in %s', async (owner, id) => {
  const open = vi.fn(async () => {})
  port.mockClear()
  expect(isRemoteLoopbackHttpLink(url, owner, id)).toBe(true)
  openOwnedSystemHttpLink(url, owner, id, open)
  await vi.waitFor(() => expect(port).toHaveBeenCalledOnce())
  expect(open).not.toHaveBeenCalled()
})
