// The window's own host is on this computer: files dragged in are not sent through the page.
import { beforeEach, expect, it, vi } from 'vitest'

const { sent } = vi.hoisted(() => ({ sent: new Array<{ method: string; params: unknown }>() }))
const imported = [{ sourcePath: '/from/a.txt', status: 'imported', destPath: '/w/src/a.txt' }]
vi.mock('../../rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: async (_target: unknown, method: string, params: unknown) => {
    sent.push({ method, params })
    if (method === 'status.get') {
      return { runtimeId: 'r', capabilities: [] }
    }
    return method === 'files.importDropped' ? { results: imported } : {}
  }
}))
vi.mock('../../../../../shared/file-write/file-mutation-ownership', () => ({
  assertFileMutationOwnershipCapability: () => {}
}))
vi.mock('../metadata/runtime-file-metadata-client', () => ({ runtimePathExists: async () => true }))

const { importExternalPathsToRuntime } = await import('./runtime-file-import-client')
const { stageClientFilesForAgent } = await import('./agent-file-staging')
const { mustCopyDropBeforeOpening } =
  await import('@/components/editor/file-drop/editor-drop-copy-first')
const { routeDroppedPath } =
  await import('@/components/sidebar/project-admission/drop/useSidebarProjectDrop')

const at = (environmentId: string) => ({
  target: { kind: 'environment' as const, environmentId },
  worktreeId: 'r::/w',
  worktreePath: '/w'
})
const here = at('murcott-local')

beforeEach(() => {
  sent.length = 0
  // As in the page of the window: it has nothing to read files with.
  vi.stubGlobal('window', {
    api: { fs: { stageExternalPathsForRuntimeUpload: async () => ({ sources: [] }) } }
  })
})

it('has the host copy them into the folder', async () => {
  const { results } = await importExternalPathsToRuntime(here, ['/from/a.txt'], '/w/src')
  expect(results).toEqual(imported)
  expect(sent.at(-1)).toMatchObject({
    method: 'files.importDropped',
    params: { relativePath: 'src', paths: ['/from/a.txt'] }
  })
})

it('names them to a CLI where they are, without a copy', async () => {
  const { staged, failed } = await stageClientFilesForAgent(
    { runtimeEnvironmentId: 'murcott-local', worktreeId: 'r::/w', worktreePath: '/w' },
    ['/from/pic one.png', 'murcott-browser-file:1/held.png']
  )
  expect(failed).toHaveLength(1)
  expect(staged).toEqual([{ sourcePath: '/from/pic one.png', hostPath: '/from/pic one.png' }])
  expect(sent).toEqual([])
})

it('opens a file of the workspace itself, and copies any other first', () => {
  const copies = (paths: string[], fileContext = here) =>
    mustCopyDropBeforeOpening({ fileContext, worktreePath: '/w' }, paths)
  expect(copies(['/w/src/a.txt'])).toBe(false)
  expect(copies(['/w/src/a.txt', '/from/a.txt'])).toBe(true)
  expect(copies(['/w/src/a.txt'], at('elsewhere'))).toBe(true)
})

it('takes a folder dropped in the window as a project of this computer', async () => {
  vi.stubGlobal('window', { murcottWindow: {} })
  expect(await routeDroppedPath('/p')).toMatchObject({ kind: 'this-computer', path: '/p' })
  vi.stubGlobal('window', {})
  expect(await routeDroppedPath('/p')).toEqual({ kind: 'local', path: '/p' })
})
