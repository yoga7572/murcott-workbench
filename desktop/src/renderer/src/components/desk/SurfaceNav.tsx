// The Alma / Herdr selector in Alma's native sidebar, with Murcott's existing workspace and bot catalog.
import { Columns2, MessageCircle, SquareKanban } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '@/components/ui/button'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { selectSurface, useSurfaceMode } from './surface'
import { useCallback } from 'react'
import { windowBridge } from '@/web/window-bridge'
import { sidebarSectionVisibility } from '../sidebar/sidebar-section-visibility'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectBotsEnabled } from '@/lib/bots-enabled'

import { useWorkspaceBoardPanel } from '../sidebar/workspace-board/surface/useWorkspaceBoardPanel'

const openProjectBoard = () => selectSurface('board')

export function useDeskSidebar(
  enabled: boolean,
  settings: Parameters<typeof sidebarSectionVisibility>[0]
) {
  const bots = useAppStoreFields(['settings', 'murcottProfileAuthStatus'], selectBotsEnabled)
  const mode = useSurfaceMode()
  const deskNav = enabled && !!windowBridge()?.board
  const panel = useWorkspaceBoardPanel(deskNav ? openProjectBoard : undefined)
  const close = panel.closeWorkspaceBoard
  const sectionsVisible =
    deskNav && mode === 'chat'
      ? { bots: true, threads: false, projects: false }
      : sidebarSectionVisibility(settings, bots)
  const openSelection = useCallback(() => {
    close()
    if (deskNav && mode === 'board') {
      selectSurface('workspace', false)
    }
  }, [close, deskNav, mode])
  return { ...panel, deskNav, sectionsVisible, openSelection }
}

export function SurfaceNav(): React.JSX.Element {
  const t = useTranslate()
  const mode = useSurfaceMode()
  const inBoard = mode === 'board'
  return (
    <nav
      data-desk-nav=""
      aria-label={t('desk.nav', 'View')}
      className="shrink-0 space-y-1 px-2 pb-1 pt-2"
    >
      <ToggleGroup
        type="single"
        variant="segmented-pill"
        size="sm"
        value={mode === 'chat' ? 'chat' : 'workspace'}
        className="w-full"
        aria-label={t('desk.nav', 'View')}
        onValueChange={(v) => {
          if (v === 'chat' || v === 'workspace') {
            selectSurface(v)
          }
        }}
      >
        <ToggleGroupItem value="chat" data-surface-mode="chat" className="flex-1 gap-2">
          <MessageCircle className="size-4" />
          {t('desk.chat', 'Chat')}
        </ToggleGroupItem>
        <ToggleGroupItem
          value="workspace"
          data-surface-mode="workspace"
          className="flex-1 gap-2"
          onClick={() => {
            if (inBoard) {
              selectSurface('workspace')
            }
          }}
        >
          <Columns2 className="size-4" />
          {t('desk.workspace', 'Workspace')}
        </ToggleGroupItem>
      </ToggleGroup>
      <Button
        data-surface-mode="board"
        size="sm"
        variant={inBoard ? 'secondary' : 'ghost'}
        aria-pressed={inBoard}
        className="w-full justify-start gap-2"
        onClick={() => selectSurface(inBoard ? 'workspace' : 'board')}
      >
        <SquareKanban className="size-4" />
        {t('desk.projectBoard', 'Project board')}
      </Button>
    </nav>
  )
}
