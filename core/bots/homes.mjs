// Host supplies a private, stable parent; never adopt an existing leaf, even if empty.
import { isAbsolute, dirname, basename, resolve, join, sep } from 'node:path'
import { mkdirSync, lstatSync, realpathSync, rmdirSync } from 'node:fs'

const slugPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
function slug(name) {
  return name.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/[^a-z0-9]+/g, '-').slice(0, 64).replace(/^-+|-+$/g, '') || 'bot'
}
function directoryStamp(path) {
  const s = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  return s?.isDirectory() ? [s.dev, s.ino, s.birthtimeNs].join('/') : null
}

export function homeCatalog(store, configured, ids) {
  if (typeof configured !== 'string' || !isAbsolute(configured) || resolve(configured) === sep)
    throw new TypeError('A dedicated absolute homesRoot is required.')
  const absolute = resolve(configured)
  // Resolve trusted parent aliases such as macOS /var, not a symlink in place of the root.
  const root = join(realpathSync(dirname(absolute)), basename(absolute))
  const group = () => store.one('SELECT * FROM bot_group_catalog WHERE slot=1')
  if (group() && group().root !== root) throw new Error('Catalog belongs to another homesRoot.')
  try { mkdirSync(root, { mode: 0o700 }) } catch (e) { if (e.code !== 'EEXIST') throw e }
  const rootStamp = directoryStamp(root)
  if (!rootStamp) throw new Error('homesRoot is not a directory.')
  function rootReady() {
    return directoryStamp(root) === rootStamp && realpathSync(root) === root
  }
  const row = id => store.one('SELECT * FROM bot_home_catalog WHERE id=?', id)
  function child(folder) {
    if (!slugPattern.test(folder)) throw new Error('Invalid stored home folder.')
    const path = resolve(root, folder)
    if (dirname(path) !== root) throw new Error('Invalid home boundary.')
    return path
  }
  function owned(r) {
    if (!r || !rootReady()) return null
    const path = child(r.folder)
    return directoryStamp(path) === r.stamp ? path : null
  }
  function emptyOnly(r) {
    const path = owned(r)
    if (!path) return
    try { rmdirSync(path) } catch (e) {
      if (!['ENOTEMPTY', 'EEXIST', 'ENOENT', 'ENOTDIR'].includes(e.code)) throw e
    }
  }
  function allocate({ kind, ownerId, name, agent = null, at }, onRollback) {
    if (!rootReady()) throw new Error('Home root changed.')
    if (!group()) store.exec('INSERT INTO bot_group_catalog VALUES (1,?,?,?)', ids(), root, at)
    const base = (kind === 'room' ? 'group-' : '') + slug(name)
    for (let i = 1; ; i++) {
      const folder = i === 1 ? base : base + '-' + i
      if (store.one('SELECT 1 FROM bot_home_catalog WHERE folder=?', folder)) continue
      const path = child(folder)
      try { mkdirSync(path, { mode: 0o700 }) } catch (e) {
        if (e.code === 'EEXIST') continue
        throw e
      }
      const stamp = directoryStamp(path)
      if (!stamp || !rootReady()) throw new Error('Home changed during allocation.')
      onRollback(() => emptyOnly({ folder, stamp }))
      const id = ids()
      store.exec('INSERT INTO bot_home_catalog VALUES (?,?,?,?,?,?,?,?,?)',
        id, folder, kind, ownerId, name, agent, stamp, at, at)
      return { folder, folderWorkspaceId: id }
    }
  }
  // `keepFolder`: the page promises that a deleted bot's folder stays, empty or not.
  function forget(r, { keepFolder = false } = {}) {
    if (!r) return
    if (!keepFolder) emptyOnly(r)
    store.exec('DELETE FROM bot_home_catalog WHERE id=?', r.id)
  }
  return {
    allocate, row, forget, pathOf: id => owned(row(id)), nameOf: id => row(id)?.name ?? null,
    rename(id, name, at) { store.exec('UPDATE bot_home_catalog SET name=?,updated=? WHERE id=?', name, at, id) },
    folders() {
      return store.many('SELECT * FROM bot_home_catalog ORDER BY rowid').map(r => ({
        id: r.id, projectGroupId: group().id, name: r.name, folderPath: child(r.folder),
        linkedTask: null, comment: '', isArchived: false, isUnread: false, isPinned: false,
        sortOrder: 0, ...(r.agent && { createdWithAgent: r.agent }),
        lastActivityAt: r.created, createdAt: r.created, updatedAt: r.updated
      }))
    },
    groups() {
      if (!store.one('SELECT 1 FROM bot_home_catalog LIMIT 1')) return []
      const g = group()
      return [{ id: g.id, name: 'Bots', parentPath: root, parentGroupId: null, createdFrom: 'manual',
        tabOrder: 0, isCollapsed: true, color: null, createdAt: g.at, updatedAt: g.at }]
    }
  }
}
