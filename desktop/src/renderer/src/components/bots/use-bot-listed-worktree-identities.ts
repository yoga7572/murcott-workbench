import { useAppStoreWithHostStatuses } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import { useMemo } from 'react'
import { readBots, useBots } from '@/lib/bot-catalog'
import { readBotGroups } from '@/lib/bot-group-catalog-snapshot'
import { useBotGroups } from '@/lib/bot-group-list'
import { getFolderWorkspaceHostIdentity } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { selectBotsListed } from '@/components/sidebar/sidebar-section-visibility'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { RuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectFolderWorkspaces } from '@/store/workspaces/catalog/workspace-record-fields'
import { selectSidebarChildrenByParentIdentity } from '@/store/slices/worktrees/metadata/cross-store-lineage-parents'
import { getBotHiddenWorktreeIdentities, getBotHomes } from '../../../../shared/bots/bot-homes'
import type { Bot } from '../../../../shared/bot-types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { Worktree } from '../../../../shared/worktree/types'
import { selectBotStoreInstallationId, selectStampedBotWorktrees } from './use-bot-worker-statuses'

const NONE: ReadonlySet<string> = new Set()
const NO_CHILDREN: ReadonlyMap<string, readonly Worktree[]> = new Map()
const EMPTY_ROWS: readonly Worktree[] = []

function hiddenIdentities(
  botHomes: ReturnType<typeof getBotHomes<Bot, FolderWorkspace>>,
  childrenByParent: ReadonlyMap<string, readonly Worktree[]>,
  rows: readonly Worktree[],
  installationIds: readonly string[],
  rooms: readonly BotGroup[],
  folders: readonly FolderWorkspace[]
): ReadonlySet<string> {
  if (botHomes.length === 0 && rooms.length === 0) {
    return NONE
  }
  const workers = getBotHiddenWorktreeIdentities(
    botHomes.map(({ home }) => home),
    childrenByParent,
    {
      rows,
      owners: botHomes.map(({ bot }, index) => ({
        botId: bot.id,
        hostId: bot.hostId,
        installationId: installationIds[index] || undefined
      }))
    }
  )
  // The original selector covers children and work dispatched to a bot. This host
  // also publishes the home folders themselves as ordinary workspace rows.
  const hidden = new Set(workers)
  for (const { home } of [...botHomes, ...getBotHomes(rooms, folders)]) {
    hidden.add(getFolderWorkspaceHostIdentity(home))
  }
  return hidden
}

/** Host identities hidden from Projects while Hide bot workspaces is on (bot-listed and top-level creates). */
export function readBotHiddenWorktreeIdentities(
  state: AppState,
  statuses: RuntimeStatuses
): ReadonlySet<string> {
  if (!state.hideBotCreatedWorkspaces || !selectBotsListed(state)) {
    return NONE
  }
  const folders = selectFolderWorkspaces(state)
  const homes = getBotHomes(readBots(), folders)
  return hiddenIdentities(
    homes,
    selectSidebarChildrenByParentIdentity(state, statuses),
    selectStampedBotWorktrees(state),
    homes.map(({ bot }) => selectBotStoreInstallationId(state, statuses, bot.hostId) ?? ''),
    readBotGroups(),
    folders
  )
}

/** Host identities hidden from Projects while Hide bot workspaces is on (bot-listed and top-level creates). */
export function useBotHiddenWorktreeIdentities(): ReadonlySet<string> {
  const hideBotCreated = useAppStoreKey('hideBotCreatedWorkspaces')
  const botsEnabled = useAppStoreFields(['settings', 'murcottProfileAuthStatus'], selectBotsListed)
  const bots = useBots(hideBotCreated && botsEnabled)
  const rooms = useBotGroups(hideBotCreated && botsEnabled)
  const folderWorkspaces = useAppStore((s) => selectFolderWorkspaces(s))
  const stampedRows = useAppStore((s) =>
    bots.length === 0 ? EMPTY_ROWS : selectStampedBotWorktrees(s)
  )
  // With no bot to list, Projects skip the sidebar-wide children projection.
  const childrenByParent = useAppStoreWithHostStatuses((s, statuses) =>
    bots.length === 0 ? NO_CHILDREN : selectSidebarChildrenByParentIdentity(s, statuses)
  )
  const botHomes = useMemo(() => getBotHomes(bots, folderWorkspaces), [bots, folderWorkspaces])
  const installationKey = useAppStoreWithHostStatuses((s, statuses) =>
    botHomes
      .map(({ bot }) => selectBotStoreInstallationId(s, statuses, bot.hostId) ?? '')
      .join('\n')
  )
  return useMemo(
    () =>
      hiddenIdentities(
        botHomes,
        childrenByParent,
        stampedRows,
        installationKey.split('\n'),
        rooms,
        folderWorkspaces
      ),
    [botHomes, stampedRows, childrenByParent, installationKey, rooms, folderWorkspaces]
  )
}
