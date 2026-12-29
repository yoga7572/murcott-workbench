// What git cannot tell us: which folders were added, under which id, and the notes on each workspace.
// Branches, commits and the list of worktrees are asked of git every time and never kept here.
import { DatabaseSync } from 'node:sqlite'

const schema = `
  CREATE TABLE IF NOT EXISTS repos (
    id TEXT PRIMARY KEY NOT NULL, path TEXT UNIQUE NOT NULL, displayName TEXT NOT NULL, badgeColor TEXT NOT NULL,
    addedAt INTEGER NOT NULL, position INTEGER NOT NULL, settings TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS worktrees (
    repoId TEXT NOT NULL REFERENCES repos(id) ON DELETE CASCADE, path TEXT NOT NULL, meta TEXT NOT NULL,
    PRIMARY KEY (repoId, path)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS project_groups (id TEXT PRIMARY KEY NOT NULL, record TEXT NOT NULL) STRICT;
  CREATE TABLE IF NOT EXISTS project_group_ranks (id TEXT PRIMARY KEY NOT NULL, record TEXT NOT NULL) STRICT;
`
const repoRow = r => r && { id: r.id, path: r.path, displayName: r.displayName, badgeColor: r.badgeColor,
  addedAt: r.addedAt, settings: JSON.parse(r.settings) }

/** `source` is a file path, ':memory:', or a DatabaseSync the caller opened and will close. */
export function openRepoStore(source) {
  const own = typeof source === 'string'
  const db = own ? new DatabaseSync(source) : source
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;')
  db.exec(schema)
  const get = (sql, ...values) => db.prepare(sql).get(...values)
  const all = (sql, ...values) => db.prepare(sql).all(...values)
  const run = (sql, ...values) => db.prepare(sql).run(...values).changes
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const value = fn(); db.exec('COMMIT'); return value }
    catch (error) { db.exec('ROLLBACK'); throw error }
  }
  const repos = () => all('SELECT * FROM repos ORDER BY position, addedAt, id').map(repoRow)
  const repo = id => repoRow(get('SELECT * FROM repos WHERE id=?', id))
  const meta = (repoId, path) => {
    const row = get('SELECT meta FROM worktrees WHERE repoId=? AND path=?', repoId, path)
    return row && JSON.parse(row.meta)
  }
  const putMeta = (repoId, path, value) => run(
    'INSERT INTO worktrees VALUES (?,?,?) ON CONFLICT(repoId,path) DO UPDATE SET meta=excluded.meta',
    repoId, path, JSON.stringify(value))
  return {
    repos, repo, meta, putMeta, transaction,
    // Only workspaces created by this host, never a path mentioned in a request or display note.
    managedPlaces: () => all("SELECT repoId, path FROM worktrees WHERE json_extract(meta, '$.managed')=1"),
    close() { if (own) db.close() },
    /** Adds the folder, or answers with the row that already has that path. */
    addRepo: row => transaction(() => {
      const known = repoRow(get('SELECT * FROM repos WHERE path=?', row.path))
      if (known) return { repo: known, created: false }
      run(`INSERT INTO repos SELECT ?,?,?,?,?,COALESCE(MAX(position),-1)+1,? FROM repos`,
        row.id, row.path, row.displayName, row.badgeColor, row.addedAt, JSON.stringify(row.settings ?? {}))
      return { repo: repo(row.id), created: true }
    }),
    updateRepo: (id, change) => transaction(() => {
      const now = repo(id)
      if (!now) return undefined
      const next = change(now)
      run('UPDATE repos SET displayName=?, badgeColor=?, settings=? WHERE id=?',
        next.displayName, next.badgeColor, JSON.stringify(next.settings), id)
      return repo(id)
    }),
    removeRepo: id => run('DELETE FROM repos WHERE id=?', id) > 0,
    /** Only a full reordering of what is there now is applied. */
    reorder: ids => transaction(() => {
      const known = new Set(repos().map(row => row.id))
      if (ids.length !== known.size || new Set(ids).size !== ids.length || ids.some(id => !known.has(id))) return false
      ids.forEach((id, position) => run('UPDATE repos SET position=? WHERE id=?', position, id))
      return true
    }),
    patchMeta: (repoId, path, patch) => transaction(() => {
      const next = { ...meta(repoId, path) }
      for (const [key, value] of Object.entries(patch)) {
        if (value === undefined) delete next[key]
        else next[key] = value
      }
      putMeta(repoId, path, next)
      return next
    }),
    removeMeta: (repoId, path) => run('DELETE FROM worktrees WHERE repoId=? AND path=?', repoId, path),
    groups: () => all('SELECT record FROM project_groups').map(row => JSON.parse(row.record)),
    groupRank: id => {
      const row = get('SELECT record FROM project_group_ranks WHERE id=?', id)
      return row && JSON.parse(row.record)
    },
    putGroup: (id, record) => run('INSERT INTO project_groups VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record',
      id, JSON.stringify(record)),
    putGroupRank: (id, record) => run('INSERT INTO project_group_ranks VALUES (?,?) ON CONFLICT(id) DO UPDATE SET record=excluded.record',
      id, JSON.stringify(record)),
    removeGroup: id => transaction(() => {
      if (!run('DELETE FROM project_groups WHERE id=?', id)) return false
      run("UPDATE repos SET settings=json_remove(settings, '$.projectGroupId') WHERE json_extract(settings, '$.projectGroupId')=?", id)
      return true
    })
  }
}
