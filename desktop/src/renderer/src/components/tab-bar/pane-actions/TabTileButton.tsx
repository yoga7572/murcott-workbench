import { Columns2, PanelsTopLeft } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import { isDesktopCreatedTabInFrameDrawnServerWorkspace } from '@/store/workspace-layout/frames/frame-drawn-desktop-created-tabs'
import {
  canMoveTabToNewPaneColumn,
  moveTabToGroup,
  moveTabToNewPaneColumn
} from './tab-move-to-pane-column'
import { tabTileAction } from './tab-tile-action'

type Props = { worktreeId: string; groupId: string; tabId: string }

/** Reuse the drag operation. Never launch a shell or copy the selected session. */
export function TabTileButton({ worktreeId, groupId, tabId }: Props): React.JSX.Element | null {
  const t = useTranslate()
  const groups = useAppStoreEntry('groupsByWorktree', worktreeId)
  const plan = tabTileAction(groups, groupId, tabId)
  if (
    !plan ||
    isDesktopCreatedTabInFrameDrawnServerWorkspace(worktreeId, tabId) ||
    (plan.kind === 'right' && !canMoveTabToNewPaneColumn(tabId, groupId))
  ) {
    return null
  }
  const label =
    plan.kind === 'right'
      ? t('auto.components.tab.bar.TabBar.tileRight', 'Tile this tab to the right')
      : t('auto.components.tab.bar.TabBar.joinOther', 'Move this tab back to the other pane')
  const Icon = plan.kind === 'right' ? Columns2 : PanelsTopLeft
  return (
    <button
      type="button"
      className="titlebar-no-drag my-auto flex h-pill w-pill shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-pill-hover-bg hover:text-foreground focus-visible:ring-1 focus-visible:ring-ring @max-[210px]/tab-strip:hidden"
      aria-label={label}
      title={label}
      onClick={() => {
        const state = useAppStore.getState()
        const next = tabTileAction(state.groupsByWorktree[worktreeId], groupId, tabId)
        if (state.activeWorktreeId !== worktreeId || next?.kind !== plan.kind) return
        if (next.kind === 'right') {
          moveTabToNewPaneColumn({ worktreeId, groupId, unifiedTabId: tabId, direction: 'right' })
        } else if (plan.kind === 'join' && next.target === plan.target) {
          moveTabToGroup({ worktreeId, unifiedTabId: tabId, groupId: next.target })
        }
      }}
    >
      <Icon aria-hidden className="size-3.5" />
    </button>
  )
}
