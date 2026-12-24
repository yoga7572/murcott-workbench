// Which worktrees a project has, asked of git, joined with the notes kept for them.
import { stat } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { gitReason, mustGit } from './git.mjs'

export const worktreeId = (repoId, worktreePath) => repoId + '::' + worktreePath
/** Split at the first '::'; a path may contain the separator itself. */
export function splitWorktreeId(id) {
  const at = id.indexOf('::')
  return at < 0 ? null : { repoId: id.slice(0, at), path: id.slice(at + 2) }
}
export const shortBranch = ref => ref.replace(/^refs\/heads\//, '')

export function parseWorktreeList(text) {
  const rows = []
  let row = null
  for (const field of text.split('\0')) {
    const space = field.indexOf(' ')
    const key = space < 0 ? field : field.slice(0, space), value = space < 0 ? '' : field.slice(space + 1)
    if (key === 'worktree') {
      row = { path: value, head: '', branch: '', isBare: false, isMainWorktree: rows.length === 0 }
      rows.push(row)
    } else if (!row) continue
    else if (key === 'HEAD') row.head = value
    else if (key === 'branch') row.branch = value
    else if (key === 'bare') row.isBare = true
    else if (key === 'locked') Object.assign(row, { locked: true }, value && { lockReason: value })
    else if (key === 'prunable') Object.assign(row, { prunable: true }, value && { prunableReason: value })
  }
  return rows
}

export async function listGitWorktrees(git, repoPath, options) {
  const answer = await git(repoPath, ['worktree', 'list', '--porcelain', '-z'], options)
  if (answer.code !== 0) throw new RpcError('git_failed', gitReason(answer))
  const rows = parseWorktreeList(answer.stdout)
  // For a submodule git names the main worktree by its git directory; the project is the folder.
  if (rows.length && !rows[0].isBare && !rows.some(row => row.path === repoPath)) {
    const [own, common] = (await mustGit(git, repoPath,
      ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir'], options)).split('\n')
    if (own === common) rows[0].path = repoPath
  }
  return rows
}

// `kind` is kept among a project's settings, and only when it is not the usual one.
export const isPlain = repo => repo.settings.kind === 'folder'
/** The workspaces of a project: what git lists, or for a plain folder the folder itself. */
export async function listRows(git, repo, options) {
  if (!isPlain(repo)) return listGitWorktrees(git, repo.path, options)
  if (!(await stat(repo.path).catch(() => null))?.isDirectory()) throw new RpcError('folder_not_found', `The folder ${repo.path} is not there.`)
  return [{ path: repo.path, head: '', branch: '', isBare: false, isMainWorktree: true }]
}

const NOTES = ['suppressedGitHubPR', 'manualOrder', 'createdAt', 'createdWithAgent', 'baseRef', 'pushTarget',
  'linkedItems', 'diffComments']
const LINKS = ['linkedIssue', 'linkedPR', 'linkedLinearIssue', 'linkedLinearIssueWorkspaceId',
  'linkedLinearIssueOrganizationUrlKey', 'linkedGitLabMR', 'linkedGitLabIssue', 'linkedBitbucketPR',
  'linkedAzureDevOpsPR', 'linkedGiteaPR', 'linkedWorkItem', 'linkedTaskSourceContext']
export const META_KEYS = [...NOTES, ...LINKS, 'comment', 'isArchived', 'isUnread', 'isPinned', 'sortOrder',
  'lastActivityAt', 'workspaceStatus']

/** One row as the page draws it. `meta` holds what we keep; everything about git comes from `row`. */
export function describeWorktree(repo, row, meta = {}) {
  const automatic = shortBranch(row.branch) || repo.displayName || path.basename(row.path)
  const managed = meta.managed === true, selectedCheckout = row.path === repo.path
  const { externalWorktreeVisibility, importedExternalWorktreePaths = [] } = repo.settings
  return {
    id: worktreeId(repo.id, row.path), repoId: repo.id, hostId: 'local', ...row,
    displayName: meta.displayName || automatic, displayNameMode: meta.displayName ? 'fixed' : 'automatic',
    comment: meta.comment ?? '',
    ...Object.fromEntries(LINKS.map(key => [key, meta[key] ?? null])),
    ...Object.fromEntries(NOTES.filter(key => meta[key] !== undefined).map(key => [key, meta[key]])),
    isArchived: meta.isArchived ?? false, isUnread: meta.isUnread ?? false, isPinned: meta.isPinned ?? false,
    sortOrder: meta.sortOrder ?? 0, lastActivityAt: meta.lastActivityAt ?? 0,
    workspaceStatus: meta.workspaceStatus ?? 'in-progress',
    ownership: managed ? 'murcott-managed' : 'external', selectedCheckout,
    // Worktrees made elsewhere stay out of the sidebar until the user asks for them.
    visible: selectedCheckout || managed || externalWorktreeVisibility === 'show' ||
      importedExternalWorktreePaths.includes(row.path),
    parentWorktreeId: null, childWorktreeIds: [], lineage: null, workspaceLineage: null
  }
}
