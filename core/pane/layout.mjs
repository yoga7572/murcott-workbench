// The split tree of one tab. A leaf is a pane; `vertical` puts the second pane to the right of the
// first, `horizontal` below it. Every function returns a new tree and leaves its input alone.
const leafNode = leafId => ({ type: 'leaf', leafId })

export function leaves(node) {
  if (node?.type === 'leaf') return [node.leafId]
  return node?.type === 'split' ? [...leaves(node.first), ...leaves(node.second)] : []
}

export function splitLeaf(node, leafId, newLeafId, direction) {
  if (node.type === 'leaf') {
    return node.leafId === leafId ? { type: 'split', direction, first: node, second: leafNode(newLeafId) } : node
  }
  return { ...node, first: splitLeaf(node.first, leafId, newLeafId, direction), second: splitLeaf(node.second, leafId, newLeafId, direction) }
}

// Without the leaves that are not in `keep`; the sibling takes the room. Null when none is left.
function prune(node, keep) {
  if (node?.type === 'leaf') return keep.has(node.leafId) ? node : null
  if (node?.type !== 'split') return null
  const first = prune(node.first, keep), second = prune(node.second, keep)
  return first && second ? { ...node, first, second } : first ?? second
}

// The layout of a tab that has exactly these panes. Whatever names a pane that is gone goes with it.
export function fitLayout(layout, panes) {
  const keep = new Set(panes.map(p => p.leaf)), has = id => keep.has(id) ? id : null
  let root = prune(layout.root, keep) ?? leafNode(panes[0].leaf)
  for (const id of keep) if (!leaves(root).includes(id)) root = { type: 'split', direction: 'vertical', first: root, second: leafNode(id) }
  const out = { ...layout, root, activeLeafId: has(layout.activeLeafId) ?? leaves(root)[0],
    expandedLeafId: has(layout.expandedLeafId), ptyIdsByLeafId: Object.fromEntries(panes.map(p => [p.leaf, p.pty])) }
  if (layout.chatLeafId !== undefined) out.chatLeafId = has(layout.chatLeafId)
  if (layout.titlesByLeafId) out.titlesByLeafId = Object.fromEntries(Object.entries(layout.titlesByLeafId).filter(([id]) => keep.has(id)))
  if (Array.isArray(layout.renamedLeafIds)) out.renamedLeafIds = layout.renamedLeafIds.filter(id => keep.has(id))
  return out
}
