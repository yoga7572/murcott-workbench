import type { PreloadApi } from '../../../preload/api-types'
import { parsePaneKey } from '../../../shared/workspace-layout/stable-pane-id'
import { windowBridge, type MurcottWindowBridge } from './window-bridge'

type NotificationClickUiApi = Pick<
  PreloadApi['ui'],
  'onDismissWorkspaceOverlays' | 'onFocusTerminal' | 'onFocusEditorTab'
>

/** The original's main process sends these three after a click; here the window names the tab only. */
export function createNotificationClickUiApi(
  bridge: Pick<MurcottWindowBridge, 'onNotificationClick'> | null = windowBridge()
): Partial<NotificationClickUiApi> {
  if (!bridge) {
    return {}
  }
  return {
    onDismissWorkspaceOverlays: (listener) => bridge.onNotificationClick(() => listener()),
    onFocusTerminal: (listener) =>
      bridge.onNotificationClick(({ worktreeId, paneKey, isChat }) => {
        const pane = isChat ? null : parsePaneKey(paneKey)
        if (pane) {
          listener({
            tabId: pane.tabId,
            worktreeId,
            leafId: pane.leafId,
            ackPaneKeyOnSuccess: paneKey,
            flashFocusedPane: true,
            scrollToBottomIfOutputSinceLastView: true
          })
        }
      }),
    onFocusEditorTab: (listener) =>
      bridge.onNotificationClick(({ worktreeId, paneKey, isChat }) => {
        if (isChat) {
          const tabId = parsePaneKey(paneKey)?.tabId ?? paneKey.slice(0, paneKey.lastIndexOf(':'))
          listener({ tabId, worktreeId, paneKey, userInitiated: true })
        }
      })
  }
}
