// How the tabs of one workspace stand: which group (a strip of tabs) each is in, in what order, and how
// the groups share the room. Tabs are named by id. A book that was never rearranged keeps none of this:
// all its tabs are in one group, in the order they were made. Nothing here changes its input.
const leaf = groupId => ({ type: 'leaf', groupId })
const without = (list, id) => list.filter(x => x !== id)
const clamp = (n, max) => Math.max(0, Math.min(Number.isInteger(n) ? n : max, max))

function prune(node, keep) {
  if (node?.type === 'leaf') return keep.has(node.groupId) ? node : null
  if (node?.type !== 'split') return null
  const first = prune(node.first, keep), second = prune(node.second, keep)
  return first && second ? { ...node, first, second } : first ?? second
}
const ids = node => node.type === 'leaf' ? [node.groupId] : [...ids(node.first), ...ids(node.second)]
const replace = (node, groupId, by) => node.type === 'leaf' ? (node.groupId === groupId ? by : node)
  : { ...node, first: replace(node.first, groupId, by), second: replace(node.second, groupId, by) }

// The stored arrangement made to fit the tabs there are: `chats` stand before the terminals where the
// person has not placed them. `active` is the tab that is shown.
export function fitGroups({ groups, tree, group, active }, chats, terminals) {
  const all = [...chats, ...terminals], known = new Set(all), chat = new Set(chats), seen = new Set()
  let out = (groups ?? []).map(g => ({ id: g.id, active: g.active,
    tabs: g.tabs.filter(id => known.has(id) && !seen.has(id) && seen.add(id)) })).filter(g => g.tabs.length)
  if (!all.length) return { groups: [], tree: null, group }
  if (!out.length) out = [{ id: group, active, tabs: [] }]
  const home = out.find(g => g.id === group) ?? out[0]
  for (const id of all) {
    if (seen.has(id)) continue
    if (chat.has(id)) home.tabs.splice(home.tabs.findLastIndex(x => chat.has(x)) + 1, 0, id)
    else home.tabs.push(id)
  }
  for (const g of out) {
    if (g.tabs.includes(active)) g.active = active
    else if (!g.tabs.includes(g.active)) g.active = g.tabs[0]
  }
  let root = prune(tree, new Set(out.map(g => g.id)))
  for (const { id } of out) {
    if (!root) root = leaf(id)
    else if (!ids(root).includes(id)) root = { type: 'split', direction: 'horizontal', first: root, second: leaf(id) }
  }
  return { groups: out, tree: root, group: (out.find(g => g.tabs.includes(active)) ?? home).id }
}

// Puts a tab into a group at `index` (at the end without one), out of the one it was in.
export function placeTab({ groups, tree }, tabId, groupId, index) {
  return { tree, groups: groups.map(g => {
    const tabs = without(g.tabs, tabId)
    if (g.id === groupId) tabs.splice(clamp(index, tabs.length), 0, tabId)
    return { ...g, tabs, active: g.id === groupId ? tabId : g.active }
  }) }
}

// The order the page drew. What it did not name (it may not have heard of it yet) keeps to the end.
export function orderTabs({ groups, tree }, groupId, order) {
  return { tree, groups: groups.map(g => {
    if (g.id !== groupId) return g
    const named = [...new Set(order)].filter(id => g.tabs.includes(id))
    return { ...g, tabs: [...named, ...g.tabs.filter(id => !named.includes(id))] }
  }) }
}

// Takes a tab out into a group of its own beside `groupId`. Null when that would only empty the group it
// is to stand beside.
export function splitGroup({ groups, tree }, tabId, groupId, direction, newId) {
  if (groups.some(g => g.id === groupId && g.tabs.length === 1 && g.tabs[0] === tabId)) return null
  const first = direction === 'left' || direction === 'up'
  const node = { type: 'split', direction: direction === 'left' || direction === 'right' ? 'horizontal' : 'vertical',
    first: leaf(first ? newId : groupId), second: leaf(first ? groupId : newId) }
  return { tree: replace(tree, groupId, node),
    groups: [...groups.map(g => ({ ...g, tabs: without(g.tabs, tabId) })), { id: newId, active: tabId, tabs: [tabId] }] }
}
