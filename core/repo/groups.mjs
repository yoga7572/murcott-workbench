import { RpcError } from '../rpc/host.mjs'

const invalid = message => new RpcError('invalid_argument', message)
const unsupported = message => new RpcError('not_supported', message)
const botsOnly = () => unsupported('This group holds bot and room folders only.')
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const own = (value, key) => Object.hasOwn(value, key)
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)
function name(value) {
  if (typeof value !== 'string' || !value.trim()) throw invalid('Missing group name')
  return value.trim()
}
function selector(p) {
  if (typeof p?.groupId !== 'string' || !p.groupId.trim()) throw invalid('Missing group id')
  return p.groupId
}
function nextOrder(rows, key) {
  let max
  for (const row of rows) if (Number.isFinite(row[key])) max = max === undefined ? row[key] : Math.max(max, row[key])
  return max === undefined ? 0 : max + 1
}

export function registerGroups(host, { store, otherGroups, findRepo, wireRepo, ids, clock, reposChanged }) {
  const groups = () => [...otherGroups().map(group => ({ ...group, ...store.groupRank(group.id) })), ...store.groups()]
    .sort((a, b) => a.tabOrder - b.tabOrder || a.name.localeCompare(b.name))
  const external = id => otherGroups().some(group => group.id === id)
  host.method('projectGroup.list', p => {
    if (p != null && (!object(p) || Object.keys(p).length)) throw new RpcError('invalid_params', 'Listing takes no parameters.')
    return { groups: groups() }
  })
  host.method('projectGroup.create', p => {
    const label = name(p?.name)
    if (p.parentPath != null || p.connectionId != null || p.parentGroupId != null ||
      (p.createdFrom !== undefined && p.createdFrom !== 'manual'))
      throw unsupported('Only manual groups without a folder or parent group are supported.')
    const at = clock()
    const group = { id: ids(), name: label, parentPath: null, connectionId: null, parentGroupId: null,
      createdFrom: 'manual', tabOrder: nextOrder(groups(), 'tabOrder'), isCollapsed: false, color: null,
      createdAt: at, updatedAt: at }
    store.putGroup(group.id, group)
    reposChanged()
    return { group }
  })
  host.method('projectGroup.update', p => {
    const id = selector(p), group = groups().find(row => row.id === id)
    if (!group) return { group: null }
    const updates = p.updates
    if (!object(updates)) throw invalid('Missing updates')
    if (external(id) && ['name', 'isCollapsed', 'color'].some(key => own(updates, key))) throw botsOnly()
    if (updates.hookSettings != null) throw unsupported('Group hook settings are not supported.')
    const next = { ...group }
    if (own(updates, 'name')) next.name = name(updates.name)
    for (const key of ['tabOrder', 'rootProjectOrder']) if (own(updates, key)) {
      if (key === 'rootProjectOrder' && updates[key] === null) delete next[key]
      else if (Number.isFinite(updates[key])) next[key] = updates[key]
      else throw invalid('Invalid ' + key)
    }
    if (own(updates, 'isCollapsed')) {
      if (typeof updates.isCollapsed !== 'boolean') throw invalid('Invalid isCollapsed')
      next.isCollapsed = updates.isCollapsed
    }
    if (own(updates, 'color')) {
      if (updates.color !== null && typeof updates.color !== 'string') throw invalid('Invalid color')
      next.color = updates.color
    }
    if (!same(group, next)) {
      if (external(id)) store.putGroupRank(id, { tabOrder: next.tabOrder, rootProjectOrder: next.rootProjectOrder })
      else { next.updatedAt = clock(); store.putGroup(id, next) }
      reposChanged()
    }
    return { group: next }
  })
  host.method('projectGroup.delete', p => {
    const id = selector(p)
    if (external(id)) throw botsOnly()
    const deleted = store.removeGroup(id)
    if (deleted) reposChanged()
    return { deleted }
  })
  host.method('projectGroup.moveProject', p => {
    const repo = findRepo(p?.repo)
    if (external(p.groupId)) throw botsOnly()
    const groupId = store.groups().find(group => group.id === p.groupId)?.id
    const siblings = store.repos().filter(row => row.id !== repo.id && (row.settings.projectGroupId ?? null) === (groupId ?? null))
    if (p.order !== undefined && !Number.isFinite(p.order)) throw invalid('Invalid order')
    const settings = { ...repo.settings, projectGroupOrder: p.order ?? nextOrder(siblings.map(row => row.settings), 'projectGroupOrder') }
    if (groupId === undefined) delete settings.projectGroupId
    else settings.projectGroupId = groupId
    const changed = !same(settings, repo.settings)
    const updated = changed ? store.updateRepo(repo.id, row => ({ ...row, settings })) : repo
    if (changed) reposChanged()
    return { repo: wireRepo(updated) }
  })
  return groups
}
