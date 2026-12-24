// The page's folder workspaces, for the only folders this host keeps: the homes of bots and rooms.
// What the page may note on one is stored; the folder itself belongs to its bot or room, so moving,
// adding or deleting it from here is refused in words.
import { stat } from 'node:fs/promises'
import { isAbsolute } from 'node:path'
import { RpcError } from '../rpc/host.mjs'

const invalid = field => { throw new RpcError('invalid_params', 'Invalid ' + field + '.') }
const refuse = sentence => { throw new RpcError('not_supported', sentence) }
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const finite = v => Number.isFinite(v), flag = v => typeof v === 'boolean'
const text = v => typeof v === 'string', words = v => text(v) && v.trim().length > 0

const KEPT = { comment: text, isArchived: flag, isUnread: flag, isPinned: flag, workspaceStatus: words,
  sortOrder: finite, manualOrder: finite, lastActivityAt: finite, createdWithAgent: words,
  pendingFirstAgentMessageRename: flag, firstAgentMessageRenameError: v => v === null || text(v) }
const NOTES = ['diffComments', 'diffCommentsBase', 'deliveredDiffCommentSnapshots']
// Nothing can be linked on this host, so only "no link" can be written.
const UNLINKED = { linkedTask: v => v === null, linkedTaskSourceContext: v => v === null,
  linkedItems: v => Array.isArray(v) && !v.length, linkedItemsBase: () => true, linkedItemsSelectionChanged: () => true }

const note = v => object(v) && text(v.id) && text(v.filePath) && text(v.body)
const DELIVERED = ['id', 'body', 'filePath', 'lineNumber', 'startLine', 'selectedText', 'source', 'updatedAt']
// The writer's list may be older than another page's edit: with the list it started from, only what the
// writer changed is applied. Delivered notes go, unless they were edited after they were delivered.
function writtenNotes(current, { diffComments, diffCommentsBase, deliveredDiffCommentSnapshots: delivered }) {
  let next = diffComments
  if (next && diffCommentsBase) {
    const base = new Map(diffCommentsBase.map(c => [c.id, c])), asked = new Map(next.map(c => [c.id, c]))
    const here = new Set(current.map(c => c.id))
    next = [...current.flatMap(c => {
      if (!base.has(c.id)) return [c]
      const after = asked.get(c.id)
      if (!after) return []
      return [JSON.stringify(base.get(c.id)) === JSON.stringify(after) ? c : after]
    }), ...next.filter(c => !base.has(c.id) && !here.has(c.id))]
  }
  if (!delivered) return next
  const sent = new Map(delivered.map(c => [c.id, c]))
  return (next ?? current).filter(c => !sent.has(c.id) || DELIVERED.some(key => sent.get(c.id)[key] !== c[key]))
}

async function look(path) {
  try {
    return (await stat(path)).isDirectory() ? { path, exists: true } : { path, exists: false, reason: 'not-directory' }
  } catch (e) {
    return { path, exists: false, reason: ['ENOENT', 'ENOTDIR'].includes(e.code) ? 'missing' : 'unavailable' }
  }
}

// `renamed(id)` is told after a folder's name changed, for whoever shows that name.
export function folderMethods(bots, { renamed = () => {} } = {}) {
  const idOf = p => words(p?.folderWorkspaceId) ? p.folderWorkspaceId : invalid('folderWorkspaceId')
  const find = id => bots.folders().find(f => f.id === id) ?? null
  const unknown = () => { throw new RpcError('folder_workspace_path_scope_not_found', 'folder_workspace_path_scope_not_found') }
  return {
    'folderWorkspace.show': p => ({ folderWorkspace: find(idOf(p)) }),
    async 'folderWorkspace.getPathStatus'(p) {
      if (p?.scope === 'path') {
        if (!words(p.path) || !isAbsolute(p.path)) invalid('path')
        return { status: p.connectionId ? { path: p.path, exists: false, reason: 'unavailable' } : await look(p.path) }
      }
      if (p?.scope === 'project-group') {
        if (!words(p.projectGroupId)) invalid('projectGroupId')
        return { status: await look((bots.groups().find(g => g.id === p.projectGroupId) ?? unknown()).parentPath) }
      }
      if (p?.scope !== 'folder-workspace') invalid('scope')
      const id = idOf(p), path = (find(id) ?? unknown()).folderPath, status = await look(path)
      // Another folder put in its place is not this home: files and terminals refuse it as well.
      return { status: status.exists && !bots.homes.pathOf(id) ? { path, exists: false, reason: 'missing' } : status }
    },
    'folderWorkspace.update'(p) {
      const id = idOf(p), updates = p.updates
      if (!object(updates)) invalid('updates')
      const extra = {}
      let name
      for (const [key, value] of Object.entries(updates)) {
        if (value === undefined) continue
        if (key === 'name') name = text(value) ? value.trim() : invalid(key)
        else if (Object.hasOwn(KEPT, key)) extra[key] = KEPT[key](value) ? value : invalid(key)
        else if (NOTES.includes(key)) { if (!Array.isArray(value) || !value.every(note)) invalid(key) }
        else if (Object.hasOwn(UNLINKED, key)) {
          if (!UNLINKED[key](value)) refuse('Murcott cannot link work items to a folder yet.')
          if (key === 'linkedItems') extra[key] = []
        } else if (key === 'folderPath') refuse('The folder of a bot or a room cannot be moved.')
        else refuse('Unsupported folder workspace field: ' + key)
      }
      const before = find(id)
      if (!before) return { folderWorkspace: null }
      const folderWorkspace = bots.noteFolder(id, { name: name || undefined, extra: now => {
        const notes = writtenNotes(now.diffComments ?? [], updates)
        return notes ? { ...extra, diffComments: notes } : extra
      } })
      if (folderWorkspace && folderWorkspace.name !== before.name) renamed(id)
      return { folderWorkspace }
    },
    'folderWorkspace.create': () => refuse('Murcott cannot add a folder without git as a workspace yet.'),
    'folderWorkspace.delete'(p) {
      const id = idOf(p)
      if (!find(id)) return { deleted: false }
      refuse('This folder belongs to a bot or a room. Delete the bot or the room instead.')
    }
  }
}
