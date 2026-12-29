import type { Tab, TabGroup } from '../../../../../shared/workspace-layout/tab-groups/tab-types'
import type { WorkspaceSessionState } from '../../../../../shared/workspace-session/workspace-session-state-types'
import { isThisComputerEnvironment } from '../../files/os-open/this-computer-host'

// Save only positions. The local host supplies live terminals on the next connection.
export function windowEditorGroups(
  session: WorkspaceSessionState,
  editors: WorkspaceSessionState
): Record<string, TabGroup[]> {
  const tabGroups = { ...editors.tabGroups }
  for (const [owner, groups] of Object.entries(tabGroups)) {
    const terminals = new Set(
      session.unifiedTabs?.[owner]
        ?.filter((tab) => tab.contentType === 'terminal')
        .map((tab) => tab.id)
    )
    if (!terminals.size) {
      continue
    }
    const originals = new Map(session.tabGroups?.[owner]?.map((group) => [group.id, group]))
    tabGroups[owner] = groups.map((group) => {
      const files = new Set(group.tabOrder)
      const slots = originals
        .get(group.id)
        ?.tabOrder.filter((id) => files.has(id) || terminals.has(id))
        .flatMap((id, index) => (terminals.has(id) ? [index] : []))
      return slots?.length ? { ...group, windowTerminalSlots: slots } : group
    })
  }
  return tabGroups
}

export function restoreLocalTerminalSlots(
  groups: TabGroup[] | null,
  environmentId: string,
  mirrored: readonly Tab[]
): TabGroup[] | null {
  if (
    !groups ||
    !isThisComputerEnvironment(environmentId) ||
    !groups.some((group) => group.windowTerminalSlots?.length)
  ) {
    return groups
  }
  const terminals = new Set(
    mirrored.filter((tab) => tab.contentType === 'terminal').map((tab) => tab.id)
  )
  if (!terminals.size) {
    return groups
  }
  return groups.map((group) => {
    const { windowTerminalSlots, ...rest } = group
    if (!windowTerminalSlots?.length) {
      return group
    }
    const live = group.tabOrder.filter((id) => terminals.has(id))
    if (live.length !== windowTerminalSlots.length) {
      return rest
    }
    const tabOrder = group.tabOrder.filter((id) => !terminals.has(id))
    live.forEach((id, i) => tabOrder.splice(windowTerminalSlots[i]!, 0, id))
    return { ...rest, tabOrder }
  })
}
