type Group = { id: string; activeTabId: string | null; tabOrder: readonly string[] }
export type TileAction = { kind: 'right' } | { kind: 'join'; target: string }

/** Only the current workspace is supplied. A join must have exactly one destination. */
export function tabTileAction(
  groups: readonly Group[] | undefined,
  groupId: string,
  tabId: string
): TileAction | null {
  const source = groups?.find((group) => group.id === groupId)
  if (!groups || source?.activeTabId !== tabId || !source.tabOrder.includes(tabId)) return null
  if (source.tabOrder.length > 1) return { kind: 'right' }
  if (groups.length !== 2) return null
  const sibling = groups.find((group) => group.id !== groupId)
  return sibling?.tabOrder.length ? { kind: 'join', target: sibling.id } : null
}
