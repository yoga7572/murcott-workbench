// The two things that change a repository: adding a worktree and removing one. Both go through git;
// nothing here deletes a directory, and a branch goes only when merged.mjs has proven it merged.
import { lstat, realpath } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { prefixOf, refreshBase } from './base.mjs'
import { WRITE_TIMEOUT, gitReason } from './git.mjs'
import { dropIfMerged } from './merged.mjs'
import { defaultBase, listBranches, remoteNames, splitRemoteRef } from './refs.mjs'
import { ownLinks, shareInto, unshare } from './shared-paths.mjs'
import { listGitWorktrees } from './worktrees.mjs'

const present = file => lstat(file).then(() => true, () => false)

// Letters of any language stay; what git or the file system refuses becomes a hyphen.
function cleanSegment(text) {
  return text.normalize('NFC').trim().replace(/[^\p{L}\p{M}\p{N}._-]+/gu, '-').replace(/-+/g, '-')
    .replace(/\.{2,}/g, '.').replace(/^[.-]+/, '').replace(/[.-]+$/, '')
}
export function folderName(input) {
  const name = cleanSegment(input)
  if (name) return name
  if (/\p{Extended_Pictographic}/u.test(input)) return 'workspace'
  throw new RpcError('invalid_name', 'Workspace name needs at least one letter or number.')
}
export function branchName(input) {
  return input.split('/').map(part => cleanSegment(part).replace(/-?\.lock$/, '-lock')).filter(Boolean).join('/') ||
    folderName(input)
}

// These two sentences are read by the page: "already exists locally" and "already exists on a remote"
// make it try the next name (shared/new-workspace/worktree-create-retry-policy.ts).
const branchTaken = (branch, where) =>
  new RpcError('branch_exists', `Branch "${branch}" already exists ${where}. Pick a different name.`)
const folderTaken = target =>
  new RpcError('path_exists', `Folder "${path.basename(target)}" already exists locally at ${target}. Pick a different name.`)

export async function resolveBase(git, repo, wanted) {
  const name = wanted || repo.settings.worktreeBaseRef || await defaultBase(git, repo.path) || 'HEAD'
  // A branch wins over a tag of the same name, as it does in the picker.
  const candidates = name === 'HEAD' || name.startsWith('refs/') ? [name] : ['refs/heads/' + name, 'refs/remotes/' + name, name]
  for (const ref of candidates) {
    const answer = await git(repo.path, ['rev-parse', '--verify', '--quiet', '--end-of-options', ref + '^{commit}'])
    if (answer.code === 0) return { name, ref, oid: answer.stdout.trim() }
  }
  if (name === 'HEAD' || (await git(repo.path, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code !== 0) {
    throw new RpcError('no_commits', 'This project has no commits yet. Make the first commit, then create a workspace.')
  }
  throw new RpcError('base_not_found', `Base branch "${name}" was not found on this computer.`)
}

const fold = ref => process.platform === 'linux' ? ref : ref.normalize('NFC').toLowerCase()

async function chooseBranch(git, repo, { branch, intent, base, rows }) {
  const valid = !branch.startsWith('-') && (await git(repo.path, ['check-ref-format', '--branch', branch])).code === 0
  if (!valid) throw new RpcError('invalid_branch', `"${branch}" is not a valid branch name.`)
  const ref = 'refs/heads/' + branch, reuse = intent === 'open-existing' || intent === 'open-existing-v2'
  const branches = await listBranches(git, repo.path)
  const local = branches.find(row => row.ref === ref)
  const busy = rows.find(row => row.branch === ref)
  if (local) {
    if (reuse && busy) {
      throw new RpcError('branch_checked_out', `Branch "${branch}" is already checked out at "${busy.path}". Open that workspace, or turn off Reuse branch to create a separate branch.`)
    }
    // Without being asked, an existing branch is used only when that loses nothing: it already stands
    // at the chosen starting point and no other worktree has it.
    if (reuse || (!intent && !busy && local.oid === base.oid)) return { existing: true }
    throw branchTaken(branch, 'locally')
  }
  if (branches.some(row => fold(row.ref) === fold(ref))) throw branchTaken(branch, 'locally')
  const remotes = await remoteNames(git, repo.path)
  const same = branches.filter(row => row.ref.startsWith('refs/remotes/') && splitRemoteRef(row.ref, remotes).branch === branch)
  const fromSame = same.some(row => row.ref === base.ref)
  if (reuse && !fromSame) {
    throw new RpcError('branch_not_found', `Branch "${branch}" was not found locally. Select its remote branch again, or turn off Reuse branch.`)
  }
  if (same.length && !fromSame) throw branchTaken(branch, 'on a remote')
  return { existing: false, track: fromSame }
}

// Git reports real paths, and the folder itself is not there yet: resolve the part that is.
async function realTarget(target) {
  const missing = []
  for (let at = target; ; at = path.dirname(at)) {
    try { return path.join(await realpath(at), ...missing) } catch {
      if (path.dirname(at) === at) return target
      missing.unshift(path.basename(at))
    }
  }
}

/**
 * Answers { row, branch, baseRef, links, warning? }; `row` is the new worktree as git lists it, `links` are
 * the shared paths that were linked into it. `settings` is what the host keeps about branch names.
 */
export async function addWorktree(git, repo, root, params, settings = {}, { fetchTimeout } = {}) {
  if (params.sparseCheckout) throw new RpcError('unsupported', 'Sparse checkout is not supported yet.')
  const requested = params.name || params.branchNameOverride || ''
  const target = await realTarget(path.join(root, folderName(requested)))
  // A name the person wrote out is theirs as it is; one Murcott makes from the workspace's name gets the prefix.
  const prefix = params.branchNameOverride ? '' : await prefixOf(git, repo.path, settings)
  const own = params.branchNameOverride || branchName(requested)
  const branch = prefix && !own.startsWith(prefix + '/') ? prefix + '/' + own : own
  let base = await resolveBase(git, repo, params.baseBranch)
  const stale = await refreshBase(git, repo.path, base.ref, { timeout: fetchTimeout })
  if (!stale) base = await resolveBase(git, repo, params.baseBranch)
  const rows = await listGitWorktrees(git, repo.path)
  const choice = await chooseBranch(git, repo, { branch, intent: params.branchIntent, base, rows })
  if (await present(target) || rows.some(row => fold(row.path) === fold(target))) throw folderTaken(target)

  const answer = await git(repo.path, ['worktree', 'add', ...(choice.existing ? [target, branch]
    : [choice.track ? '--track' : '--no-track', '-b', branch, target, choice.track ? base.ref : base.oid])], { timeout: WRITE_TIMEOUT })
  const failure = answer.code !== 0 && gitReason(answer)
  if (failure) {
    if (/a branch named .* already exists/.test(failure)) throw branchTaken(branch, 'locally')
    if (/already exists/.test(failure)) throw folderTaken(target)
  }
  const row = (await listGitWorktrees(git, repo.path))
    .find(entry => entry.path === target && entry.branch === 'refs/heads/' + branch)
  if (!row) throw new RpcError('git_failed', `Could not create the workspace. ${failure || 'Git does not list it.'}`)
  const { links, problems } = await shareInto(repo.path, target, repo.settings.symlinkPaths)
  // A post-checkout hook that fails makes git report failure although the worktree is there.
  const warnings = [failure && 'The workspace was created, but git reported a problem: ' + failure, stale, ...problems].filter(Boolean)
  return { row, branch, links, baseRef: base.ref.startsWith('refs/remotes/') ? base.ref : base.name === 'HEAD' ? undefined : base.name,
    ...(warnings.length ? { warning: warnings.join('\n') } : {}) }
}

// The page decides what to offer next from these words (shared/worktree/removal/removal.ts):
// a dirty worktree and one with submodules may be forced, a locked one never.
function removalRefusal(target, reason) {
  if (/contains modified or untracked files/.test(reason)) {
    return new RpcError('worktree_dirty', 'Worktree has uncommitted or untracked changes.')
  }
  if (/working trees containing submodules cannot be moved or removed/.test(reason)) {
    return new RpcError('worktree_submodules', 'This checkout contains submodule repositories, and Git refuses to remove it without force (working trees containing submodules cannot be moved or removed). Force also deletes anything in those submodules that was never pushed: commits, local branches and stashes.')
  }
  return new RpcError('git_failed', `Failed to delete worktree at ${target}. ${reason}`)
}
function lockedRefusal(reason) {
  return new RpcError('worktree_locked', 'Worktree is locked by Git. ' + (reason ? `Lock reason: ${reason}. ` : '') +
    'Run git worktree unlock <worktree-path> from its repository, then retry deletion.')
}

// What `git worktree remove` would refuse without force, asked beforehand: the programs that run in the
// folder are ended before it goes, and that must not happen for a removal that is then refused. `links` are
// the links made for the workspace that are still the same: they are taken away first, so they do not count.
async function refuseUnclean(git, target, links) {
  const ask = async args => {
    const answer = await git(target, args, { timeout: WRITE_TIMEOUT })
    if (answer.code !== 0) throw removalRefusal(target, gitReason(answer))
    return answer.stdout
  }
  // Git's own rule: a submodule counts once it was checked out here, not when it is only named.
  const inner = [...(await ask(['ls-files', '--stage', '-z'])).matchAll(/(?:^|\0)160000 [^\t]*\t([^\0]+)/g)].map(m => path.join(target, m[1], '.git'))
  const kept = path.resolve(target, (await ask(['rev-parse', '--git-path', 'modules'])).trim())
  for (const place of [kept, ...inner]) {
    if (await present(place)) throw removalRefusal(target, 'working trees containing submodules cannot be moved or removed')
  }
  if ((await ask(['-c', 'status.showUntrackedFiles=normal', 'status', '--porcelain', '--ignore-submodules=none',
    '--', '.', ...links.map(link => ':(exclude,literal)' + link.path)])).trim()) {
    throw removalRefusal(target, 'contains modified or untracked files')
  }
}

/**
 * Answers what `worktree.rm` replies. `links` are the shared paths linked when it was made, `baseRef` what it started from.
 * `before(row)` runs while everything still stands, and stops the deletion by throwing. `vacate` is called once nothing
 * speaks against the deletion any more, just before it; when it fails, nothing is removed. */
export async function removeWorktree(git, repo, target, { force = false, requireMissingCheckout = false, links, baseRef,
  before, vacate = async () => {} } = {}) {
  const rows = await listGitWorktrees(git, repo.path)
  const row = rows.find(entry => entry.path === target)
  if (row?.isMainWorktree || target === repo.path) {
    throw new RpcError('main_worktree', `Refusing to delete protected worktree path: ${target}`)
  }
  const there = await present(target)
  if (!row) {
    await vacate()
    return { removed: true, branchDeleted: false, ...(there
      ? { warning: `${target} is no longer a Git worktree, so its folder was left on disk.` } : {}) }
  }
  if (row.locked) throw lockedRefusal(row.lockReason)
  const nested = rows.find(entry => entry !== row && entry.path.startsWith(target + path.sep))
  if (nested) {
    throw new RpcError('nested_worktree', `Refusing to delete worktree because it contains another registered worktree: ${nested.path}`)
  }
  if (requireMissingCheckout && there) throw new RpcError('checkout_present', `The folder at ${target} is there again, so it was left in place.`)
  // Commits made without a branch are held by nothing once the worktree is gone; the page then shows how to get them back.
  const unsaved = !row.branch && /[1-9a-f]/.test(row.head) &&
    !(await git(repo.path, ['for-each-ref', '--count=1', '--contains', row.head])).stdout.trim()
  if (there) await before?.(row)
  if (!force && there) await refuseUnclean(git, target, await ownLinks(target, links))
  await vacate()
  // Our own links go first: they are no change of the person's, and nothing may follow them.
  const putBack = await unshare(target, links)
  // The setting matters: with untracked files hidden, git would take the worktree for clean and delete them.
  let answer
  try {
    answer = await git(repo.path, ['-c', 'status.showUntrackedFiles=normal', 'worktree', 'remove',
      ...(force ? ['--force'] : []), target], { timeout: WRITE_TIMEOUT })
  } catch (error) { await putBack(); throw error }
  if (answer.code !== 0) { await putBack(); throw removalRefusal(target, gitReason(answer)) }
  return { removed: true, ...(row.branch ? await dropIfMerged(git, repo, row.branch.replace(/^refs\/heads\//, ''), baseRef)
    : { branchDeleted: false, branchDeleteOutcome: 'detached' }),
    ...(unsaved ? { unsavedDetachedHead: row.head,
      warning: `Its commits are on no branch. Recover them with: git branch <name> ${row.head}` } : {}) }
}

/** The label a new workspace starts with: undefined means "follow the branch". */
export function initialLabel(params, branch) {
  const kind = params.displayNameKind ??
    (params.displayName !== undefined || params.nameWasGenerated === true ? 'generated' : 'user')
  const label = (params.displayName ?? params.name ?? '').replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]+/gu, ' ').trim()
  return !label || (kind !== 'user' && label === branch) ? undefined : label
}
