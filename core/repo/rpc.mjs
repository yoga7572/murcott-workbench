// Projects and their git worktrees, as the page asks for them. Request and answer shapes follow the
// page's own contract (desktop/src/shared); what is not done yet answers with a legal empty value.
import { randomUUID } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { registerActions } from './actions.mjs'
import { browseDirectory } from './browse.mjs'
import { addWorktree, initialLabel, removeWorktree, resolveBase } from './change.mjs'
import { atRisk } from './at-risk.mjs'
import { createCrawler } from './crawl.mjs'
import { compareBranch, diffBranchFile, diffFile } from './compare.mjs'
import { ignoredPaths, readChunk, readDirectory, readPreview, readText, statFile, pathsExist } from './files.mjs'
import { createGit, gitReason, gitWithin } from './git.mjs'
import { registerGroups } from './groups.mjs'
import { belongsToRepository, folderId, isCheckout, notRepository } from './folder.mjs'
import { agentWish, openFirst, openSetup } from './first-tabs.mjs'
import { importDropped, keepDropped } from './dropped.mjs'
import { createHistory, localBranches, searchRefs } from './history.mjs'
import { commit, stage, stageScope, unstage } from './index.mjs'
import { findFiles, listAll, listMarkdown, listPage } from './listing.mjs'
import { checkTarget, cloneInto, cloneTarget, createProject } from './make.mjs'
import { missingTerminals } from './missing.mjs'
import { findNested } from './nested.mjs'
import { confine, isInside } from './paths.mjs'
import { defaultBase, remoteNames, searchBranches } from './refs.mjs'
import { remoteFileUrl } from './remote-file-url.mjs'
import { searchText } from './search.mjs'
import { dropAnyway, leftBehind } from './merged.mjs'
import { archiveScript, runArchive } from './archive.mjs'
import { hooksAt, hooksIn, mustBeDecided, planSetup } from './setup.mjs'
import { pausedOperation, readStatus, readUpstream } from './status.mjs'
import { openRepoStore } from './store.mjs'
import { createTrash } from './trash.mjs'
import { resolveTerminalPath, terminalGrants } from './terminal-path.mjs'
import { registerUnbuilt } from './unbuilt.mjs'
import { watchTree } from './watch.mjs'
import { META_KEYS, describeWorktree, isPlain, listRows, splitWorktreeId, worktreeId } from './worktrees.mjs'
import { createStaged } from './staged.mjs'
import { createFile, createFolder, meantForHere, writeFile, writeIfUnchanged } from './write.mjs'

const NEUTRAL = '#737373'
// Settings the page keeps on a project.
const REPO_SETTINGS = ['repoIcon', 'upstream', 'hookSettings', 'editorFormatter', 'worktreeBaseRef', 'worktreeBasePath',
  'symlinkPaths', 'dictationTerms', 'issueSourcePreference', 'defaultJiraProject', 'ghAccount', 'forkSyncMode',
  'agentWorkspaceTrust', 'externalWorktreeVisibility', 'externalWorktreeVisibilityPromptDismissedAt',
  'externalWorktreeInboxBaselinePaths', 'importedExternalWorktreePaths', 'agentWorktreeVisibility',
  'customWorktreeVisibilitySources', 'worktreeVisibilitySourcePreferences', 'externalWorktreeDiscoverySuppressedAt',
  'hiddenAt', 'projectGroupId', 'browserProfileId', 'projectGroupOrder', 'sourceControlAi', 'workspaceCleanupPolicy']
const VISIBILITY = ['externalWorktreeVisibility', 'importedExternalWorktreePaths']
const PATH_LISTS = ['importedExternalWorktreePaths', 'externalWorktreeInboxBaselinePaths', 'symlinkPaths']
const REF_LIMIT = 1000

const invalid = message => new RpcError('invalid_argument', message)
const text = (value, message) => {
  if (typeof value !== 'string' || !value.trim()) throw invalid(message)
  return value
}
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const limitOf = (value, fallback) => {
  if (value === undefined) return fallback
  if (!Number.isSafeInteger(value) || value <= 0) throw new RpcError('invalid_limit', 'invalid_limit')
  return value
}
function badge(value) {
  const hex = typeof value === 'string' && /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim())?.[1].toLowerCase()
  return hex ? '#' + (hex.length === 3 ? [...hex].map(c => c + c).join('') : hex) : undefined
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b)

const wireRepo = ({ settings, ...row }) => ({ ...row, kind: 'git', externalWorktreeVisibilityLegacy: false, ...settings })

/**
 * `git` belongs to the service: closing the one ends the other.
 * `db` is a file path, ':memory:' or an open DatabaseSync. `workspaces()` answers the page's own
 * { workspaceDir, nestWorkspaces, branchPrefix, branchPrefixCustom } once the host keeps settings; until then the default place is used.
 * `folderOf(id)` is the absolute path of the plain folder behind a workspace `folder:<id>`, or null when
 * there is none (any more).
 * `trash(files)` puts full paths into the Trash; tests bring their own.
 * `limits` ({ commitTimeout, searchTimeout, in ms, folder: { files, time } }) is for tests.
 */
export function registerRepoRpc(host, { db, events, home = os.homedir(), clock = Date.now, ids = randomUUID,
  git = createGit(), workspaces = () => ({}), limits = {}, folderOf = () => null, trash = createTrash(),
  // `dropsDir`: where files dragged in are kept that would be gone soon.
  crawler = createCrawler(), localWindow = false, dropsDir = null,
  folderWorkspaces = () => [], otherGroups = () => [],
  // What Settings has for a CLI ({ args, env, launch?, permissionMode? }), for the one a new workspace starts with.
  launchDefaults = () => null,
  // Ends what runs in a workspace (its id) or in all of a project ({ repoId }) before that is taken away.
  // While it is held nothing new starts there. It throws when something would not end.
  vacate = async () => ({ release() {}, forget() {} }),
  // The names of the programs `vacate` would end in a workspace (its id), so that the person is told first.
  programs = async () => ({ names: [], complete: true }) }) {
  const store = openRepoStore(db)
  // Terminals come later than projects, and on some hosts not at all: { open(params, extra) } or null.
  let terminals = null
  let grants = null
  const archiving = new Set()
  const stopGit = async () => { for (const stop of archiving) stop(); await git.close?.() }
  const reposChanged = () => events.emit({ type: 'reposChanged' })
  const worktreesChanged = (repoId, more) => events.emit({ type: 'worktreesChanged', repoId, ...more })

  function findRepo(selector) {
    const value = text(selector, 'Missing repo selector')
    const repo = value.startsWith('path:') ? store.repos().find(row => row.path === value.slice(5))
      : store.repo(value.replace(/^id:/, ''))
    if (!repo) throw new RpcError('repo_not_found', 'This project is no longer in Murcott.')
    return repo
  }
  const gone = () => new RpcError('selector_not_found', 'This workspace is no longer there.')

  // To be asked about git's side of a folder is a mistake of the asker, not a sign that it is gone.
  const noWorktree = () => new RpcError('folder_workspace', 'This workspace is a plain folder, not a git worktree.')
  async function findFolder(selector) {
    const given = await folderOf(folderId(selector))
    const root = given && await realpath(given).catch(() => null)
    if (!root || !(await stat(root)).isDirectory()) throw gone()
    return { id: 'folder:' + folderId(selector), given, root }
  }

  // The page names a worktree by id. Only a path git lists for that project is ever used.
  async function findWorktree(selector, options) {
    const value = text(selector, 'Missing worktree selector')
    if (folderId(value)) { await findFolder(value); throw noWorktree() }
    const by = /^(path|branch):([^]*)$/.exec(value)
    if (by) {
      for (const repo of store.repos()) {
        const rows = await listRows(git, repo, options).catch(() => [])
        const row = rows.find(entry => by[1] === 'path' ? entry.path === by[2]
          : by[2] && entry.branch === 'refs/heads/' + by[2].replace(/^refs\/heads\//, ''))
        if (row) return { repo, row }
      }
      throw gone()
    }
    const named = splitWorktreeId(value.replace(/^id:/, '')), repo = named && store.repo(named.repoId)
    if (!repo) throw gone()
    const row = (await listRows(git, repo, options)).find(entry => entry.path === named.path)
    if (!row) throw gone()
    return { repo, row }
  }
  /**
   * Any workspace the page can open: { id, root, git, plain }. `plain()` tells whether it is a folder
   * without a repository of its own; git asked through `git` never finds one further up.
   */
  async function findPlace(selector, options) {
    if (folderId(selector)) {
      const { id, given, root } = await findFolder(selector), own = gitWithin(git, root)
      return { id, root: given, git: own, plain: async () => !await isCheckout(own, root, options) }
    }
    const { repo, row } = await findWorktree(selector, options)
    if (isPlain(repo)) {
      const real = await realpath(row.path), own = gitWithin(git, real)
      return { id: worktreeId(repo.id, row.path), root: row.path, git: own, crawler,
        plain: async () => !await isCheckout(own, real, options) }
    }
    return { id: worktreeId(repo.id, row.path), root: row.path, git, plain: async () => false }
  }
  /** A method that needs only the folder of the workspace it is about. */
  const inWorktree = answer => async (p, { signal, partial }) => {
    const place = await findPlace(p?.worktree, { signal })
    return answer(place.root, p, { signal, partial }, place)
  }
  /** One that asks git. In a plain folder it is refused, or answered by `otherwise` where the page has a way to show that. */
  const inRepository = (answer, otherwise = () => { throw notRepository() }) => inWorktree(async (root, p, options, place) =>
    await place.plain() ? otherwise(p, root, options) : answer(place.git, root, p, options, place))
  // A request the page can give up on comes as a subscription: it gets its one answer and stays open.
  // Before that `partial` can send what is known so far; only to a page that asked for it in `batches`.
  const both = (name, answer) => {
    host.method(name, answer)
    host.stream(name, async (p, ctx, out) => { out.result(await answer(p, p?.batches === true ? { ...ctx, partial: out.result } : ctx)) })
  }
  const describe = (repo, row) => describeWorktree(repo, row, store.meta(repo.id, row.path))

  /** Where git says the project's folder is; a bare repository is its own folder. */
  async function inspect(requested) {
    const refusal = () => new RpcError('not_a_git_repository', 'Not a valid git repository: ' + requested)
    let dir
    try {
      dir = await realpath(requested)
      if (!(await stat(dir)).isDirectory()) throw refusal()
    } catch { throw refusal() }
    const answer = await git(dir, ['rev-parse', '--path-format=absolute', '--is-bare-repository', '--is-inside-work-tree',
      '--git-common-dir'])
    if (answer.code !== 0) {
      const reason = gitReason(answer)
      throw /not a git repository/i.test(reason) ? refusal() : new RpcError('git_refused', 'Git ' + reason)
    }
    const [bare, inside, ...rest] = answer.stdout.replace(/\n$/, '').split('\n'), common = rest.join('\n')
    if (inside === 'true') {
      const top = await git(dir, ['rev-parse', '--path-format=absolute', '--show-toplevel'])
      if (top.code === 0) return { root: top.stdout.replace(/\n$/, ''), common }
    }
    if (bare === 'true') return { root: common, common }
    throw refusal()
  }

  host.method('repo.list', () => ({ repos: store.repos().map(wireRepo), repoIconIds: {} }))
  const label = (p, root) => (typeof p.displayName === 'string' && p.displayName.trim()) || path.basename(root).replace(/\.git$/, '') || root
  const record = (root, displayName, settings) => store.addRepo({ id: ids(), path: root, badgeColor: NEUTRAL, addedAt: clock(), displayName, settings })
  /** → { repo, created }; `changed` when a project that was a plain folder is a repository now. */
  async function addRepository(requested, p = {}) {
    const { root, common } = await inspect(requested)
    // A worktree of a project that is already here is that project.
    const real = file => realpath(file).catch(() => null)
    const main = await real(common)
    for (const repo of store.repos()) {
      // The folder itself was added before it had a repository: from now on it is one.
      if (isPlain(repo) && repo.path === root) {
        return { repo: store.updateRepo(repo.id, ({ settings: { kind, ...settings }, ...row }) => ({ ...row, settings })), created: false, changed: true }
      }
      if (!isPlain(repo) && (repo.path === root || [await real(repo.path), await real(path.join(repo.path, '.git'))].includes(main))) {
        return { repo, created: false }
      }
    }
    return record(root, label(p, root))
  }
  async function addFolder(requested, p) {
    const root = await realpath(requested).catch(() => null)
    if (!root || !(await stat(root)).isDirectory()) throw new RpcError('folder_not_found', 'There is no folder at ' + requested)
    // One that is a repository itself can do all a folder can, and more.
    const own = await inspect(root).catch(error => { if (error.code !== 'not_a_git_repository') throw error; return null })
    return own?.root === root ? addRepository(root, p) : record(root, label(p, root), { kind: 'folder' })
  }
  host.method('repo.add', async p => {
    const requested = text(p?.path, 'Missing repo path')
    if (!path.isAbsolute(requested)) throw invalid('Project path must be an absolute path')
    const { repo, created, changed } = await (p.kind === 'folder' ? addFolder : addRepository)(requested, p)
    if (created || changed) reposChanged()
    if (changed) worktreesChanged(repo.id)
    return { repo: wireRepo(repo) }
  })
  host.method('repo.rm', async p => {
    const { id } = findRepo(p?.repo), held = await vacate({ repoId: id })
    try {
      if (store.removeRepo(id)) reposChanged()
      held.forget()
    } finally { held.release() }
    return { removed: true }
  })
  host.method('repo.update', p => {
    const { id } = findRepo(p?.repo), updates = p.updates
    if (!isObject(updates)) throw invalid('Missing updates')
    if (updates.kind !== undefined && updates.kind !== wireRepo(findRepo(p.repo)).kind) throw new RpcError('unsupported', 'Whether a project is a git repository cannot be changed here. Add its folder again.')
    for (const key of PATH_LISTS) {
      if (updates[key] !== undefined && !(Array.isArray(updates[key]) && updates[key].every(row => typeof row === 'string'))) throw invalid('Invalid ' + key)
    }
    for (const key of ['worktreeBaseRef', 'worktreeBasePath']) {
      if (updates[key] != null && typeof updates[key] !== 'string') throw invalid('Invalid ' + key)
    }
    let before
    const repo = store.updateRepo(id, row => {
      before = row
      const settings = { ...row.settings }
      for (const key of REPO_SETTINGS) {
        if (updates[key] === null || updates[key] === '') delete settings[key]
        else if (updates[key] !== undefined) settings[key] = updates[key]
      }
      return { displayName: (typeof updates.displayName === 'string' && updates.displayName.trim()) || row.displayName,
        badgeColor: badge(updates.badgeColor) ?? row.badgeColor, settings }
    })
    if (!same(before, repo)) reposChanged()
    if (VISIBILITY.some(key => !same(before.settings[key], repo.settings[key]))) worktreesChanged(id)
    return { repo: wireRepo(repo) }
  })
  host.method('repo.reorder', p => {
    if (!Array.isArray(p?.orderedIds)) throw invalid('Missing orderedIds')
    if (!store.reorder(p.orderedIds)) return { status: 'rejected' }
    reposChanged()
    return { status: 'applied' }
  })
  both('repo.baseRefDefault', async p => {
    const repo = findRepo(p?.repo)
    if (isPlain(repo)) return { defaultBaseRef: null, remoteCount: 0 }
    // `startFrom`: what a new workspace is about to start from, '' for the project's own choice.
    const start = typeof p.startFrom === 'string' && await resolveBase(git, repo, p.startFrom).catch(() => null)
    const unpushed = start && await leftBehind(git, repo.path, start.ref)
    return { defaultBaseRef: await defaultBase(git, repo.path), remoteCount: (await remoteNames(git, repo.path)).length,
      ...(unpushed ? { unpushed } : {}) }
  })
  both('repo.searchRefs', (p, ctx) => {
    const repo = findRepo(p?.repo)
    if (typeof p.query !== 'string') throw invalid('Missing query')
    if (isPlain(repo)) return { refs: [], refDetails: [], truncated: false }
    return searchBranches(git, repo.path, { query: p.query, limit: Math.min(limitOf(p.limit, 25), REF_LIMIT),
      remoteOnly: p.namespace === 'remote' }, { signal: ctx?.signal })
  })
  host.method('repo.sparsePresets', p => { findRepo(p?.repo); return { presets: [] } })
  // What murcott.yaml asks for, read where the new workspace will start, or else in the project's folder.
  both('repo.hooksCheck', async p => {
    const repo = findRepo(p?.repo), source = p.createSource
    let found = null
    if (source && !isPlain(repo)) {
      const base = await resolveBase(git, repo, (source.kind === 'branch' && source.ref) || source.baseBranch).catch(() => null)
      if (base) found = await hooksAt(git, repo.path, base.oid)
    }
    const { exists, hooks } = found ?? await hooksIn(repo.path)
    return { status: 'ok', hasHooks: exists, hooks, mayNeedUpdate: false }
  })
  both('repo.gitAvailable', async () => ({ available: await git(home, ['--version']).then(answer => answer.code === 0, () => false) }))
  both('repo.defaultCreateParent', () => ({ parentPath: path.join(home, 'murcott/projects') }))
  host.method('repo.create', async p => {
    const { root, ...refused } = await createProject(git, p ?? {})
    if (!root) return refused
    const { repo, created } = await (p.kind === 'folder' ? addFolder : addRepository)(root, {})
    if (created) reposChanged()
    return { repo: wireRepo(repo) }
  })
  both('repo.checkCloneTarget', async p => ({ target: await checkTarget(p) }))
  both('repo.clone', async (p, ctx) => {
    cloneTarget(p)
    const { repo, created } = await addRepository(await cloneInto(git, p, { signal: ctx?.signal }))
    if (created) reposChanged()
    return { repo: wireRepo(repo) }
  })

  both('files.browseServerDir', async p => {
    const listing = await browseDirectory(p?.path, home, { markGitRepos: p?.markGitRepos === true })
    if (p?.checkProject !== true) return listing
    // Inspect just the selected folder. Never probe its children (Desktop and
    // Documents can trigger macOS permission dialogs). Follow directory aliases.
    const dir = await realpath(listing.resolvedPath)
    if (dir === path.parse(dir).root) return { ...listing, projectKind: 'root' }
    if (dir === await realpath(home)) return { ...listing, projectKind: 'home' }
    if (!listing.entries.some(item => item.name === '.git')) return { ...listing, projectKind: 'folder' }
    // A linked worktree uses a file. Conversely an empty .git directory proves nothing.
    const info = await inspect(dir).catch(() => null)
    return { ...listing, projectKind: info?.root === dir ? 'git' : 'unconfirmed' }
  })
  both('projectGroup.scanNested', async p => {
    const selectedPath = text(p?.path, 'Missing folder path'), startedAt = performance.now()
    const isRepo = await inspect(selectedPath).then(() => true, error => {
      // Anything but a plain "no" is for repo.add to explain, which the page calls next.
      if (error.code === 'not_a_git_repository') return false
      return true
    })
    const found = isRepo ? { repos: [], truncated: false, timedOut: false, maxDepth: 0, maxRepos: 0, timeoutMs: null } : await findNested(selectedPath)
    return { selectedPath, selectedPathKind: isRepo ? 'git_repo' : 'non_git_folder', stopped: false, ...found,
      durationMs: Math.round(performance.now() - startedAt) }
  })
  host.method('projectGroup.importNested', async p => {
    const parent = text(p?.parentPath, 'Missing folder path')
    if (!Array.isArray(p.projectPaths) || !p.projectPaths.length || p.projectPaths.some(row => typeof row !== 'string')) throw invalid('Missing projectPaths')
    if (p.mode !== 'separate') {
      throw new RpcError('unsupported', 'Murcott cannot make one project out of several repositories, or group them, yet. Import them separately.')
    }
    const inside = await realpath(parent).catch(() => null), projects = []
    let changed = false
    for (const file of new Set(p.projectPaths)) {
      const failed = (errorCode, error) => { projects.push({ path: file, status: 'failed', errorCode, error }) }
      const real = path.isAbsolute(file) ? await realpath(file).catch(() => null) : null
      if (!inside || !real || real === inside || !isInside(inside, real)) { failed('not_in_scan', 'This folder is not inside the one that was chosen.'); continue }
      try {
        // Somewhere inside a repository is not one of its own.
        if ((await inspect(real)).root !== real) throw new RpcError('not_a_git_repository', 'Not a valid git repository: ' + file)
        const { repo, created, changed: turned } = await addRepository(real)
        changed ||= created || turned
        projects.push({ path: file, projectId: repo.id, status: created ? 'imported' : 'already-known' })
      } catch (error) {
        if (!(error instanceof RpcError)) throw error
        failed(error.code === 'not_a_git_repository' ? 'not_git_repository' : 'import_failed', error.message)
      }
    }
    if (changed) reposChanged()
    const count = status => projects.filter(row => row.status === status).length
    return { projects, importedCount: count('imported'), alreadyKnownCount: count('already-known'), failedCount: count('failed') }
  })

  const groups = registerGroups(host, { store, otherGroups, findRepo, wireRepo, ids, clock, reposChanged })

  both('worktree.detectedList', async (p, ctx) => {
    const repo = findRepo(p?.repo), answer = { repoId: repo.id, repoKind: isPlain(repo) ? 'folder' : 'git' }
    try {
      const rows = await listRows(git, repo, { signal: ctx?.signal })
      return { ...answer, authoritative: true, source: 'git', worktrees: rows.map(row => describe(repo, row)) }
    } catch (error) {
      if (!(error instanceof RpcError)) throw error
      // Not authoritative: the page keeps the rows it has instead of taking them for deleted.
      return { ...answer, authoritative: false, source: 'metadata-fallback', worktrees: [], unavailableReason: error.message }
    }
  })
  both('worktree.list', async p => {
    const limit = limitOf(p?.limit, 200), repos = p?.repo ? [findRepo(p.repo)] : store.repos()
    const lists = await Promise.all(repos.map(async repo => {
      // One unreadable project does not hide the others; asked for alone, it says why.
      const rows = await listRows(git, repo).catch(error => { if (p?.repo) throw error; return [] })
      return rows.map(row => describe(repo, row)).filter(row => row.visible)
    }))
    const worktrees = lists.flat()
    return { worktrees: worktrees.slice(0, limit), totalCount: worktrees.length, truncated: worktrees.length > limit }
  })
  host.method('worktree.lineageList', () => ({ lineage: {}, workspaceLineage: {}, crossStoreLineage: {} }))
  host.method('worktree.listRetiredNames', p => {
    const { id } = findRepo(p?.repo)
    return { retiredNamesByRepo: { [id]: [] }, retiredNameTiersByRepo: { [id]: 0 } }
  })
  host.method('worktree.prefetchCreateBase', p => { findRepo(p?.repo); return null })

  // The review notes are read from here before a new one is added to them.
  both('worktree.show', async p => {
    const { repo, row } = await findWorktree(p?.worktree)
    return { worktree: describe(repo, row) }
  })

  host.method('worktree.set', async p => {
    const { repo, row } = await findWorktree(p?.worktree)
    if (p.parentWorktree || p.crossStoreParent) throw new RpcError('unsupported', 'Nesting workspaces is not supported yet.')
    const patch = {}
    for (const key of META_KEYS) if (p[key] !== undefined) patch[key] = p[key] ?? undefined
    // An empty name goes back to following the branch.
    if (typeof p.displayName === 'string') patch.displayName = p.displayName.trim() || undefined
    for (const key of ['isArchived', 'isUnread', 'isPinned']) if (patch[key] !== undefined && typeof patch[key] !== 'boolean') throw invalid('Invalid ' + key)
    for (const key of ['sortOrder', 'manualOrder', 'lastActivityAt', 'createdAt']) if (patch[key] !== undefined && !Number.isFinite(patch[key])) throw invalid('Invalid ' + key)
    if (patch.comment !== undefined && typeof patch.comment !== 'string') throw invalid('Invalid comment')
    const before = describe(repo, row)
    store.patchMeta(repo.id, row.path, patch)
    const worktree = describe(repo, row)
    if (!same(before, worktree)) worktreesChanged(repo.id)
    return { worktree }
  })
  host.method('worktree.persistSortOrder', p => {
    if (!Array.isArray(p?.orderedIds) || p.orderedIds.some(id => typeof id !== 'string')) throw invalid('Missing orderedIds')
    const rows = [...new Set(p.orderedIds)].map(id => ({ id, ...splitWorktreeId(id) }))
      .filter(row => row.path && store.repo(row.repoId))
    const ranks = rows.map(row => store.meta(row.repoId, row.path)?.sortOrder)
    // Higher comes first. An order that already holds is not written again.
    if (ranks.every((rank, at) => Number.isFinite(rank) && (at === 0 || ranks[at - 1] > rank))) return { updated: 0 }
    const now = clock(), byRepo = new Map()
    rows.forEach((row, at) => {
      const sortOrder = now - at * 1000
      store.patchMeta(row.repoId, row.path, { sortOrder })
      byRepo.set(row.repoId, [...byRepo.get(row.repoId) ?? [], { worktreeId: row.id, sortOrder }])
    })
    for (const [repoId, sortOrders] of byRepo) worktreesChanged(repoId, { sortOrderOnly: true, sortOrders })
    return { updated: rows.length }
  })
  const folderProject = what => new RpcError('folder_project', `This project is a plain folder without git, so ${what}.`)
  host.method('worktree.create', async p => {
    const repo = findRepo(p?.repo)
    if (isPlain(repo)) throw folderProject('it has no branches to make another workspace from')
    for (const key of ['name', 'baseBranch', 'branchNameOverride', 'compareBaseRef', 'displayName', 'comment']) {
      if (p[key] != null && typeof p[key] !== 'string') throw invalid('Invalid ' + key)
    }
    // Until the host keeps settings of its own, the page sends the ones it has with each request.
    const sent = Object.fromEntries(['branchPrefix', 'branchPrefixCustom'].filter(key => typeof p[key] === 'string').map(key => [key, p[key]]))
    const settings = { workspaceDir: path.join(home, 'murcott/workspaces'), nestWorkspaces: true, ...sent, ...workspaces() }
    const top = path.resolve(repo.path, repo.settings.worktreeBasePath || settings.workspaceDir)
    const nested = p.nestWorkspaces ?? settings.nestWorkspaces
    const root = nested ? path.join(top, path.basename(repo.path).replace(/\.git$/, '')) : top
    // Everything that can be refused is, while there is nothing to clean up.
    const wish = agentWish(p, launchDefaults)
    mustBeDecided(repo, (await hooksIn(repo.path)).hooks, p.setupDecision)
    const { row, branch, baseRef, links, warning } = await addWorktree(git, repo, root, p, settings, { fetchTimeout: limits.fetchTimeout })
    const now = clock(), meta = { managed: true, createdAt: now, lastActivityAt: now }
    for (const key of META_KEYS) if (p[key] != null && !['createdAt', 'lastActivityAt', 'baseRef', 'sortOrder'].includes(key)) meta[key] = p[key]
    const label = initialLabel(p, branch), base = p.compareBaseRef || baseRef
    // Whatever was noted about an earlier worktree at this path is not about this one.
    store.putMeta(repo.id, row.path, { ...meta, ...(label ? { displayName: label } : {}), ...(base ? { baseRef: base } : {}),
      ...(links.length ? { links } : {}) })
    worktreesChanged(repo.id)
    const worktree = describe(repo, row)
    const { answer, warnings } = await openFirst(terminals, git, repo, worktree,
      { wish, draft: p.startupDraft, plan: planSetup(repo, (await hooksIn(row.path)).hooks, p) })
    const notes = [warning, ...warnings].filter(Boolean).join('\n')
    return { worktree, lineage: null, workspaceLineage: null, ...answer, ...(notes ? { warning: notes } : {}) }
  })
  // The commands of a branch that differed from the approved ones, now that the person has read them.
  host.method('worktree.runApprovedSetup', async p => {
    const { repo, row } = await findWorktree(p?.worktree)
    if (isPlain(repo)) throw folderProject('it has no setup')
    const { receipt, script, mismatch } = planSetup(repo, (await hooksIn(row.path)).hooks, { setupDecision: 'run', approvedSetupHash: p.approvedSetupHash })
    if (mismatch) return { status: 'mismatch', setupTrustMismatch: mismatch }
    if (!script) return { status: receipt.state }
    await openSetup(terminals, git, repo, describe(repo, row), script)
    return { status: 'started' }
  })
  host.method('worktree.rm', async p => {
    const named = splitWorktreeId(text(p?.worktree, 'Missing worktree selector').replace(/^id:/, ''))
    const repo = named && store.repo(named.repoId)
    // "Gone" would make the page drop a folder that is still there.
    if (folderId(p.worktree)) { await findFolder(p.worktree); throw noWorktree() }
    if (!repo) throw gone()
    if (isPlain(repo)) throw folderProject('its only workspace is the folder itself. Remove the project instead; its files stay')
    if (p.approvedNestedWorktrees) throw new RpcError('unsupported', 'Deleting nested workspaces together is not supported yet. Delete the inner one first.')
    const { links, baseRef } = store.meta(repo.id, named.path) ?? {}
    let archived = {}
    // The page asks before it lets a repository's own script run; without that it sends runHooks: false.
    const before = async row => {
      const script = p.runHooks === true && archiveScript(repo, (await hooksIn(row.path)).hooks)
      if (script) archived = await runArchive(git, repo, { path: row.path, id: worktreeId(repo.id, row.path) }, script,
        { force: p.force === true, waived: p.allowFailedArchiveHook === true, links, timeout: limits.archiveTimeout, running: archiving })
    }
    let held
    try {
      const result = await removeWorktree(git, repo, named.path, { force: p.force === true, requireMissingCheckout: p.requireMissingCheckout === true,
        links, baseRef, before, vacate: async () => { held = await vacate(repo.id + '::' + named.path) } })
      store.removeMeta(repo.id, named.path)
      worktreesChanged(repo.id)
      held?.forget()
      return { ...result, ...archived }
    } finally { held?.release() }
  })

  both('worktree.teardownMissingTerminals', missingTerminals({ findRepo, inspect, git, vacate }))

  both('git.atRiskLocalFiles', async (p, ctx) => {
    const { repo, row } = await findWorktree(p?.worktree, { signal: ctx?.signal })
    if (isPlain(repo)) throw folderProject('git ignores nothing in it')
    const [lost, running] = await Promise.all([atRisk(git, row.path, repo.path, { signal: ctx?.signal }),
      programs(worktreeId(repo.id, row.path)).catch(() => ({ names: [], complete: false }))])
    return { ...lost, ...(running.names.length || !running.complete ? { running } : {}) }
  })
  // The page names the workspace that is gone; what is left of it is the branch.
  host.method('worktree.forceDeleteBranch', async p => {
    const named = splitWorktreeId(text(p?.worktree, 'Missing worktree selector').replace(/^id:/, '')), repo = named && store.repo(named.repoId)
    if (!repo || isPlain(repo)) throw gone()
    await dropAnyway(git, repo, p)
    return { deleted: true }
  })

  const status = inRepository((git, root, p, { signal }) => readStatus(git, root, p, signal),
    // The words the page's own host uses for a folder, whatever repository may lie around it.
    async (p, root, { signal }) => ({ entries: [], conflictOperation: 'unknown', readError: 'fatal: not a git repository (or any of the parent directories): .git',
      // Said only to who asks, so that a page can word it as it is.
      ...(p.includeOuterRepository === true && await belongsToRepository(git, root, { signal }) ? { insideRepository: true } : {}) }))
  // Asked for as a subscription it answers once and stays open, as the recorded host does; the page asks again.
  both('git.status', status)
  host.method('git.upstreamStatus', inRepository((git, root, p, { signal }) => readUpstream(git, root, { pushTarget: p.pushTarget, signal }),
    () => ({ hasUpstream: false, ahead: 0, behind: 0 })))
  // Without a repository nothing is ignored; the file tree asks this for every folder it shows.
  host.method('git.checkIgnored', inRepository((git, root, p, options) => ignoredPaths(git, root, p.paths, options), () => []))
  host.method('git.branchCompare', inRepository((git, root, p, options) => compareBranch(git, root, text(p.baseRef, 'Missing base ref'), options),
    p => ({ summary: { baseRef: String(p.baseRef ?? ''), baseOid: null, compareRef: 'HEAD', headOid: null, mergeBase: null, changedFiles: 0,
      status: 'error', errorMessage: notRepository().message }, entries: [] })))
  host.method('git.diff', inRepository(diffFile))
  host.method('git.branchDiff', inRepository(diffBranchFile))
  host.method('git.remoteFileUrl', inRepository(remoteFileUrl, () => null))
  const readHistory = createHistory()
  both('git.history', inRepository(readHistory))
  both('git.refs', inRepository((git, root, p, options) => searchRefs(git, root, { ...options, query: p.query })))
  both('git.localBranches', inRepository((git, root, _p, options) => localBranches(git, root, options)))
  both('git.conflictOperation', inRepository((git, root, _p, options) => pausedOperation(git, root, options), () => 'unknown'))

  // Always the whole folder: the page takes a plain list also when it asked for one page of it.
  host.method('files.readDir', inWorktree((root, p) => readDirectory(root, p.relativePath, { followSymlinks: p.followSymlinks === true })))
  host.method('files.read', inWorktree(async (root, p, _options, { id }) => ({ worktree: id, ...await readText(root, p.relativePath) })))
  both('files.pathsExist', inWorktree((root, p) => pathsExist(root, p.relativePaths)))
  both('files.stat', inWorktree((root, p) => statFile(root, p.relativePath)))
  both('files.readChunk', inWorktree((root, p) => readChunk(root, p.relativePath, p.offset, p.length)))
  both('files.readPreview', inWorktree((root, p) => readPreview(root, p.relativePath)))

  const foreground = async (key, owner) => {
    try { return await terminals?.foreground?.(key, owner) } catch { return null }
  }
  const workspacesForLinks = async () => {
    const found = [...folderWorkspaces()]
    for (const repo of store.repos()) {
      const rows = await listRows(git, repo).catch(() => [])
      for (const row of rows) if (!row.isBare && !row.prunable) found.push({ id: worktreeId(repo.id, row.path), root: row.path })
    }
    return found
  }
  both('files.resolveTerminalPath', inWorktree((_root, p, _options, place) =>
    resolveTerminalPath(place, p, { home, foreground, workspaces: workspacesForLinks, grants })))
  for (const [name, kind] of [['readTerminalArtifact', 'read'], ['readTerminalArtifactPreview', 'preview'],
    ['readTerminalArtifactChunk', 'chunk'], ['statTerminalArtifact', 'stat']]) {
    both('files.' + name, inWorktree((_root, p, _options, place) => {
      if (!grants) throw new RpcError('terminal_file_grant_expired', 'terminal_file_grant_expired')
      return grants.read(kind, place, p)
    }))
  }

  // Searching and listing. What .gitignore leaves out stays out, but opening a file by name can ask for it.
  // A plain folder has no such list; there the folders tools keep for themselves are left out.
  // A folder the person opened can hold any number of files, a bot's own holds few.
  const inListing = answer => inWorktree(async (root, p, { signal, partial }, { id, git, plain, crawler }) => {
    const folder = await plain()
    return answer(git, root, p, { signal, partial, plain: folder, folder: limits.folder, ...(folder && crawler ? { crawler } : {}) }, id)
  })
  both('files.search', inListing((git, root, p, options) => searchText(git, root, p, { ...options, timeout: limits.searchTimeout })))
  const paged = answer => inListing(async (git, root, p, options, id) => ({ worktree: id, rootPath: root, ...await answer(git, root, p, options) }))
  both('files.searchPaths', paged(findFiles))
  both('files.list', paged((git, root, _p, options) => listPage(git, root, options)))
  both('files.listAll', inListing(listAll))
  both('files.listMarkdownDocuments', inListing((git, root, _p, options) => listMarkdown(git, root, options)))

  // Changes run to their end even when the page has gone: half of one would be worse than one nobody watched.
  const changing = answer => inWorktree((root, p) => { meantForHere(p); return answer(root, p) })
  const staged = createStaged(limits.staged, (id, ctx) => findPlace(id, ctx))
  const stagedChange = answer => inWorktree((root, p, _options, place) => {
    meantForHere(p)
    return answer(root, p, place.id)
  })
  both('files.saveBegin', stagedChange(staged.begin))
  both('files.saveChunk', staged.chunk)
  both('files.saveCommit', staged.commit)
  both('files.saveAbort', staged.abort)
  both('files.writeBase64Chunk', stagedChange(staged.upload))
  both('files.replaceWithUpload', stagedChange(staged.replace))
  both('files.write', changing(writeFile))
  both('files.writeIfUnchanged', changing(writeIfUnchanged))
  if (localWindow) {
    both('files.importDropped', changing(importDropped))
    host.method('files.keepDropped', p => keepDropped(p?.paths, dropsDir))
  } else for (const name of ['files.importDropped', 'files.keepDropped'])
    host.method(name, () => { throw new RpcError('method_not_found', 'Files on this computer are only read for its own window.') })
  both('files.createFile', changing((root, p) => createFile(root, p.relativePath)))
  both('files.createDir', changing((root, p) => createFolder(root, p.relativePath)))
  both('git.stage', inRepository((git, root, p) => stage(git, root, [p.filePath])))
  both('git.unstage', inRepository((git, root, p) => unstage(git, root, [p.filePath])))
  both('git.bulkStage', inRepository((git, root, p) => p.scope === undefined ? stage(git, root, p.filePaths) : stageScope(git, root, p.scope)))
  both('git.bulkUnstage', inRepository((git, root, p) => unstage(git, root, p.filePaths)))
  both('git.commit', inRepository((git, root, p) => commit(git, root, p.message, { timeout: limits.commitTimeout })))
  registerActions({ both, changing, inRepository, inWorktree, trash,
    moved: place => { const repoId = splitWorktreeId(place.id)?.repoId; if (repoId) worktreesChanged(repoId) } })

  const watches = new Map()
  host.stream('files.watch', async (p, { signal }, out) => {
    const { root } = await findPlace(p?.worktree, { signal })
    await confine(root, '')
    const subscriptionId = 'files-watch-' + randomUUID()
    const failed = error => {
      out.result({ type: 'error', message: `Watching this workspace stopped (${error.code ?? 'unknown'}).` })
      out.end()
    }
    let stop
    try {
      stop = watchTree(root, { delay: p.batchCadence === 'interval' ? 100 : 150, onError: failed,
        onEvents: found => out.result({ type: 'changed', worktree: p.worktree, events: found }) })
    } catch (error) { throw new RpcError('watch_failed', `This workspace cannot be watched (${error.code ?? 'unknown'}).`) }
    watches.set(subscriptionId, { end: out.end, stop })
    out.result({ type: 'ready', subscriptionId })
    return () => { watches.delete(subscriptionId); stop() }
  })
  host.method('files.unwatch', p => {
    watches.get(p?.subscriptionId)?.end()
    return { unsubscribed: true }
  })

  // Whether there is a git to work with is looked up until there is one. There is no `gh` here.
  let gitFound = false
  host.method('preflight.check', async () => {
    gitFound ||= await git(path.parse(home).root, ['--version']).then(({ code }) => code === 0, () => false)
    return { git: { installed: gitFound }, gh: { installed: false, authenticated: false } }
  })
  // No GitHub or other service is connected: every lookup answers "none", in the shape of a real one.
  host.method('hostedReview.forBranch', p => {
    findRepo(p?.repo)
    return p.reportReadOutcome === true ? { review: null, readOutcome: 'provider' } : null
  })
  host.method('hostedReview.getCreationEligibility', async p => {
    const repo = findRepo(p?.repo), head = typeof p.branch === 'string' && p.branch.trim() || null
    return { provider: 'unsupported', review: null, reviewLookupOutcome: 'not_found',
      defaultBaseRef: isPlain(repo) ? null : await defaultBase(git, repo.path), head, canCreate: false,
      blockedReason: head && head !== 'HEAD' ? 'unsupported_provider' : 'detached_head', nextAction: null }
  })
  const noPullRequest = p => { findRepo(p?.repo); return { kind: 'no-pr', fetchedAt: clock() } }
  host.method('github.prForBranch', noPullRequest)
  // The page asks as a subscription, so that it can give up waiting; one answer is all it takes.
  host.stream('github.prForBranch', (p, _ctx, out) => { out.result(noPullRequest(p)) })

  registerUnbuilt(both)

  return {
    // Ends the git still at work first, and settles when it is gone; the store is closed after its last answer.
    async close() {
      for (const { stop } of watches.values()) stop()
      watches.clear()
      grants?.clear()
      staged.close()
      try { await Promise.all([stopGit(), crawler?.close()]) } finally { store.close() }
    },
    stopGit, groups,
    useTerminals(open, foreground, trustedLocalBackend = false) {
      terminals = open && { open, foreground }
      if (localWindow && open && trustedLocalBackend) grants ??= terminalGrants(clock)
      else { grants?.clear(); grants = null }
    },
    registeredPlaces: () => [
      ...store.repos().flatMap(r => [r.path, ...(r.settings.importedExternalWorktreePaths ?? [])]
        .filter(root => path.isAbsolute(root)).map(root => ({ id: worktreeId(r.id, root), root }))),
      ...store.managedPlaces().map(r => ({ id: worktreeId(r.repoId, r.path), root: r.path }))
    ],
    get watching() { return watches.size },
    project(id) {
      const repo = store.repo(id)
      return repo && { ...wireRepo(repo), workspaces: path.resolve(repo.path,
        repo.settings.worktreeBasePath || workspaces().workspaceDir || path.join(home, 'murcott/workspaces')) }
    },
    /** What a workspace's id stands for: { name, repoId, repoName }, or null when it is of no project here. */
    placeOf(id) {
      const cut = id.indexOf('::'), repo = cut > 0 ? store.repo(id.slice(0, cut)) : null
      if (!repo) return null
      const at = id.slice(cut + 2)
      return { name: store.meta(repo.id, at)?.displayName || path.basename(at), repoId: repo.id, repoName: repo.displayName }
    },
    // True when a request is about one of these projects: it carries a project's id or folder.
    names(params) {
      const text = params === undefined ? '' : JSON.stringify(params)
      return text.length > 2 && store.repos().some(repo => text.includes(repo.id) || text.includes(JSON.stringify(repo.path).slice(1, -1)))
    } }
}
