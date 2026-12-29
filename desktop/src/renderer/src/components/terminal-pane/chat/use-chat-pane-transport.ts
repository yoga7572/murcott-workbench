import { useCallback, useSyncExternalStore } from 'react'
import { subscribePaneTransport } from '../pty-connection/lifecycle/pane-transport-changes'

type Pane = { id: number; container: HTMLElement }
type Transports = { current: ReadonlyMap<number, { getPtyId(): string | null | undefined }> }

export function useChatPaneTransport(pane: Pane | null, transports: Transports): string | null {
  // Reopening into chat may render before the existing terminal attaches. The
  // layout can already have this ID, so a store update is not guaranteed.
  const container = pane?.container
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!container) {
        return () => {}
      }
      return subscribePaneTransport(container, notify)
    },
    [container]
  )
  return useSyncExternalStore(subscribe, () =>
    pane ? (transports.current.get(pane.id)?.getPtyId() ?? null) : null
  )
}
