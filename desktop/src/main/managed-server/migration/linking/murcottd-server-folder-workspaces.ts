import { z } from 'zod'
import { lazyZodSchema } from '../../../../shared/schema/lazy-zod-schema'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import {
  resolveFolderWorkspaceHost,
  type FolderHostCatalog
} from '../../../../shared/folder-workspaces/folder-workspace-execution-host'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { listServerRows } from '../catalog/murcottd-server-catalog-rows'
import type { CatalogRequestOptions } from '../catalog/murcottd-migration-request'
import type { MurcottdServerRepository } from './murcottd-server-repositories'

/** Include groups because they can supply a folder's host. */
export type MurcottdServerFolderCatalog = Omit<FolderHostCatalog, 'repos'>

const hostFields = () => ({
  connectionId: z.string().nullish(),
  executionHostId: z.string().nullish()
})

const ServerFolderWorkspacesSchema = lazyZodSchema(() =>
  z.object({
    folderWorkspaces: z.array(
      z.object({
        id: z.string().min(1),
        folderPath: z.string().min(1),
        projectGroupId: z.string().min(1),
        ...hostFields()
      })
    )
  })
)

const ServerProjectGroupsSchema = lazyZodSchema(() =>
  z.object({
    groups: z.array(
      z.object({
        id: z.string().min(1),
        parentGroupId: z.string().nullish(),
        ...hostFields()
      })
    )
  })
)

export async function listRemoteMurcottdFolderCatalog(
  pairingCode: string,
  options: CatalogRequestOptions = {}
): Promise<MurcottdServerFolderCatalog> {
  const [folders, groups] = await Promise.all([
    listServerRows(pairingCode, 'folderWorkspace.list', 'folder_workspaces', options),
    listServerRows(pairingCode, 'projectGroup.list', 'project_groups', options)
  ])
  return {
    folderWorkspaces: ServerFolderWorkspacesSchema.parse(folders).folderWorkspaces,
    projectGroups: ServerProjectGroupsSchema.parse(groups).groups.map((group) => ({
      ...group,
      parentGroupId: group.parentGroupId ?? null
    }))
  }
}

/** Link same-id/path folders only on the server's own host; other same-id rows still import and must conflict rather than alias. */
export function folderWorkspacesHeldByServer(
  incoming: readonly Pick<FolderWorkspace, 'id' | 'folderPath'>[],
  server: MurcottdServerFolderCatalog,
  serverRepositories: readonly MurcottdServerRepository[]
): string[] {
  const catalog = { ...server, repos: serverRepositories }
  const serverFolderById = new Map(
    server.folderWorkspaces.map((workspace) => [workspace.id, workspace.folderPath])
  )
  return incoming
    .filter((workspace) => {
      const serverFolder = serverFolderById.get(workspace.id)
      return (
        serverFolder !== undefined &&
        normalizeRuntimePathForComparison(serverFolder) ===
          normalizeRuntimePathForComparison(workspace.folderPath) &&
        // A row its group places on another host is a different folder, though stored bare.
        resolveFolderWorkspaceHost(catalog, workspace.id).kind === 'local'
      )
    })
    .map((workspace) => workspace.id)
}
