// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import type * as Calls from '../../runtime/client/web-runtime-calls'

const call = vi.hoisted(() => vi.fn(async () => ({ defaultBaseRef: null, remoteCount: 0 })))
vi.mock('../../runtime/client/web-runtime-calls', async (importOriginal) => ({
  ...(await importOriginal<typeof Calls>()),
  callRuntimeResult: call
}))
const { createReposApi } = await import('./web-repositories-api')

it('tells the host where a new workspace is about to start, and only when asked about that', async () => {
  const api = createReposApi()
  await api.getBaseRefDefault({ repoId: 'shop', startFrom: '' })
  await api.getBaseRefDefault({ repoId: 'shop' })
  expect(call.mock.calls).toEqual([
    ['repo.baseRefDefault', { repo: 'shop', startFrom: '' }],
    ['repo.baseRefDefault', { repo: 'shop' }]
  ])
})
