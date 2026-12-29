import type { DirEntry } from '../../../../../shared/file-listing/directory-entry'
import type { FilesystemPathFlavor } from '../../../../../shared/file-access/filesystem-path-flavor'
import { sortDirEntries } from '../../../../../shared/file-listing/file-name-sort'
import { callRuntimeRpc } from '../../rpc/calls/runtime-rpc-call'

export type RuntimeServerDirectoryListing = {
  projectKind?: 'home' | 'root' | 'git' | 'folder' | 'unconfirmed'
  resolvedPath: string
  entries: DirEntry[]
  pathFlavor: FilesystemPathFlavor
}

export async function browseRuntimeServerDirectory(
  environmentId: string,
  path: string,
  /** `wake`: the user opened or navigated this listing, so it may boot an idle-stopped WSL host. */
  options: { wake?: true; checkProject?: true } = {}
): Promise<RuntimeServerDirectoryListing> {
  const listing = await callRuntimeRpc<RuntimeServerDirectoryListing>(
    { kind: 'environment', environmentId },
    'files.browseServerDir',
    options.checkProject ? { path, checkProject: true } : { path },
    { timeoutMs: 15_000, ...(options.wake ? { wake: true } : {}) }
  )
  return { ...listing, entries: sortDirEntries(listing.entries) }
}
