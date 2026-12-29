import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { findBotGroupRoom } from '../../../shared/bots/bot-group'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { readBotGroups, subscribeToBotGroupChanges } from '@/lib/bot-group-catalog-snapshot'
import { readBots, subscribeToBotChanges } from '@/lib/bot-catalog-snapshot'
import { activateStructuredAgentSessionById } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { botGroupRoomLabel } from '@/lib/bot-group-room-label'
import { isThisComputerHost } from '@/lib/files/os-open/this-computer-host'
import { noteLocalHome, restoreRoomHomes, saveRoomHomes } from '@/lib/local-room-homes'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'

// The host restores terminal tabs. The room above them is a view, so keep only
// its id. Never persist a terminal selector or start a new member to restore it.
const key = 'murcott.room.front.v1'
const homePrefix = 'home:'

function remembered(): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function save(id: string | null): void {
  try {
    if (id === remembered()) {
      return
    }
    if (id) {
      localStorage.setItem(key, id)
    } else {
      localStorage.removeItem(key)
    }
  } catch {
    // With storage disabled the room is still reachable in the sidebar.
  }
}

export function LocalRoomReturn(): null {
  const [pending, resume] = useState(remembered)
  const initialFront = useRef(pending)
  useEffect(() => restoreRoomHomes(initialFront.current), [])
  const groups = useSyncExternalStore(subscribeToBotGroupChanges, readBotGroups)
  const bots = useSyncExternalStore(subscribeToBotChanges, readBots)
  const ready = useAppStore((state) => state.terminalStartupRestorationReady)
  const workspace = useAppStore((state) => state.activeWorktreeId)
  const view = useAppStore((state) => state.activeView)
  const front = useAppStore(selectFrontTab)
  const restoringHome = pending?.startsWith(homePrefix) ? pending.slice(homePrefix.length) : null
  const homeTab = useAppStore((state) => {
    if (!restoringHome || !workspace) {
      return null
    }
    return (
      state.unifiedTabsByWorktree[workspace]?.find(
        (tab) =>
          tab.contentType === 'agent-session' &&
          tab.entityId === restoringHome &&
          isThisComputerHost(tab.executionHostId)
      )?.id ?? null
    )
  })
  useEffect(() => {
    if (!pending) {
      if (ready && (front || view !== 'terminal' || !workspace)) {
        const member = bots.find(
          (bot) =>
            isThisComputerHost(bot.hostId) &&
            folderWorkspaceKey(bot.folderWorkspaceId) === workspace
        )
        if (front && member?.chatSessionId) {
          const home =
            front.contentType === 'agent-session' &&
            isThisComputerHost(front.executionHostId) &&
            member.chatSessionId === front.entityId
          noteLocalHome(member.chatSessionId, home)
          if (home) {
            save(homePrefix + front.entityId)
            return
          }
        }
        const room =
          front?.contentType === 'room' && isThisComputerHost(front.executionHostId)
            ? front.entityId
            : null
        if (room) {
          saveRoomHomes(room)
        }
        save(room)
      }
      return
    }
    const controller = new AbortController()
    const cancel = () => {
      controller.abort()
      resume(null)
    }
    window.addEventListener('pointerdown', cancel, { capture: true, signal: controller.signal })
    window.addEventListener('keydown', cancel, { capture: true, signal: controller.signal })
    if (restoringHome) {
      // Only select an existing Home after the host has put its own tab back.
      // bots.chat.open would also create a new CLI for a missing session.
      if (
        ready &&
        workspace &&
        view === 'terminal' &&
        homeTab &&
        bots.some(
          (bot) =>
            isThisComputerHost(bot.hostId) &&
            bot.chatSessionId === restoringHome &&
            folderWorkspaceKey(bot.folderWorkspaceId) === workspace
        )
      ) {
        if (front?.id !== homeTab) {
          activateStructuredAgentSessionById({ worktreeId: workspace, sessionId: restoringHome })
        }
        cancel()
      }
      return () => controller.abort()
    }
    const place = findBotGroupRoom(groups, pending)
    if (ready && front?.contentType === 'room') {
      cancel()
    } else if (ready && workspace && place && isThisComputerHost(place.group.hostId)) {
      const { group, threadId } = place
      const valid = () => {
        const state = useAppStore.getState()
        return (
          !controller.signal.aborted &&
          state.activeView === 'terminal' &&
          state.activeWorktreeId === folderWorkspaceKey(group.folderWorkspaceId) &&
          findBotGroupRoom(readBotGroups(), pending)?.group.id === group.id
        )
      }
      if (valid()) {
        void import('@/lib/bot-group-catalog')
          .then(
            ({ openBotGroupRoom }) =>
              valid() &&
              openBotGroupRoom(
                group,
                pending,
                botGroupRoomLabel(group, threadId),
                valid,
                controller.signal,
                'shown'
              )
          )
          .catch(() => false)
          .finally(() => {
            if (!controller.signal.aborted) {
              cancel()
            }
          })
      } else {
        cancel()
      }
    }
    return () => controller.abort()
  }, [pending, ready, workspace, view, front, groups, bots, restoringHome, homeTab])
  return null
}
