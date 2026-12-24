// Which branches may go with their workspace: only those whose changes are already in another branch.
import { RpcError } from '../rpc/host.mjs'
import { FETCH_TIMEOUT } from './base.mjs'
import { gitReason } from './git.mjs'
import { branchCleanup, capabilities } from './lib/repo-lib.generated.mjs'
import { defaultBase, remoteNames } from './refs.mjs'
import { listGitWorktrees } from './worktrees.mjs'

const known = new capabilities.GitCapabilityCache()
const headOf = async (git, repoPath, branch) =>
  (await git(repoPath, ['rev-parse', '--verify', '--quiet', `refs/heads/${branch}^{commit}`])).stdout.trim()

/** The runner the shared proof is written for: it throws what git refuses. */
const runner = (git, repoPath) => async (args, { stdin, encoding } = {}) => {
  // Replacement refs could show a history the stored commits never had.
  const answer = await git(repoPath, ['--no-replace-objects', ...args], { input: stdin, encoding, ...(args.includes('fetch') ? { timeout: FETCH_TIMEOUT } : {}) })
  if (answer.code !== 0) throw Object.assign(Error(answer.stderr || 'git failed'), answer)
  return answer
}

async function isMerged(git, repoPath, branch, head, baseRef) {
  const run = runner(git, repoPath), targets = await branchCleanup.getBranchCleanupTargetRefs(run, branch)
  if (baseRef) {
    const full = (await git(repoPath, ['rev-parse', '--symbolic-full-name', '--verify', '--quiet', '--end-of-options', baseRef])).stdout.trim()
    // The branch's own copy on a remote says only that it was pushed.
    const own = full === 'refs/heads/' + branch || (full.startsWith('refs/remotes/') && full.endsWith('/' + branch))
    if (full && !own && !targets.includes(full)) targets.unshift(full)
  }
  return branchCleanup.branchHasNoUnmergedChangesWithLazyTargetRefresh(run, branch, targets, known, undefined, head)
}
// Both sentences are read by the page (shared/git/branches/preserved-branch-force-delete-refusal.ts).
const moved = branch => new RpcError('branch_moved', `Local branch "${branch}" changed after the workspace was deleted. Review it before deleting it.`)

/** Deletes the branch only while it still stands at `head` and no workspace has it open. */
async function drop(git, repoPath, branch, head) {
  const open = async () => (await listGitWorktrees(git, repoPath)).find(row => row.branch === 'refs/heads/' + branch)
  const busy = await open()
  if (busy) throw new RpcError('branch_checked_out', `Local branch "${branch}" is checked out in another worktree.`)
  const answer = await git(repoPath, ['update-ref', '--no-deref', '-d', 'refs/heads/' + branch, head])
  if (answer.code !== 0) {
    if (await headOf(git, repoPath, branch) !== head) throw moved(branch)
    throw new RpcError('git_failed', gitReason(answer))
  }
  await git(repoPath, ['config', '--remove-section', 'branch.' + branch])
}

/** After its workspace is gone. → the part of the reply that says what became of the branch. */
export async function dropIfMerged(git, repo, branch, baseRef) {
  const head = await headOf(git, repo.path, branch).catch(() => '')
  if (!head) return { branchDeleted: false, branchDeleteOutcome: 'not-found' }
  const kept = { branchDeleted: false, branchDeleteOutcome: 'preserved', preservedBranch: { branchName: branch, head } }
  try {
    // The branch everything else starts from stays, wherever it is merged.
    const standing = [await defaultBase(git, repo.path), repo.settings.worktreeBaseRef].filter(Boolean)
      .map(name => name.replace(/^refs\/(heads|remotes)\//, ''))
    const remotes = await remoteNames(git, repo.path)
    if (['main', 'master', ...standing, ...standing.map(name => remotes.reduce((text, remote) => text.startsWith(remote + '/') ? text.slice(remote.length + 1) : text, name))].includes(branch)) {
      return { branchDeleted: false, branchDeleteOutcome: 'preserved', warning: `Branch "${branch}" is one this project starts from, so it was kept.` }
    }
    if (!await isMerged(git, repo.path, branch, head, baseRef)) return kept
    await drop(git, repo.path, branch, head)
    return { branchDeleted: true, branchDeleteOutcome: 'deleted' }
  } catch (error) {
    if (error.code === 'branch_checked_out') return { branchDeleted: false, branchDeleteOutcome: 'checked-out' }
    // Not proven is not merged.
    return kept
  }
}

/** What the person asks for after having been told that the branch was kept. */
export async function dropAnyway(git, repo, { branchName, expectedHead }) {
  if (typeof branchName !== 'string' || !/^[0-9a-f]{40,64}$/.test(expectedHead ?? '') ||
      (await git(repo.path, ['check-ref-format', 'refs/heads/' + branchName])).code !== 0) throw new RpcError('invalid_argument', 'Invalid branch')
  const head = await headOf(git, repo.path, branchName)
  if (!head) throw new RpcError('branch_not_found', `Branch "${branchName}" is no longer there.`)
  if (head !== expectedHead) throw moved(branchName)
  await drop(git, repo.path, branchName, expectedHead)
}

/** Commits of this workspace that are on no remote: { count, branch }, or null in a project without remotes. */
export async function unpushed(git, root) {
  if (!(await remoteNames(git, root)).length) return null
  const answer = await git(root, ['rev-list', '--count', 'HEAD', '--not', '--remotes'])
  if (answer.code !== 0) return null
  return { count: Number(answer.stdout), branch: (await git(root, ['symbolic-ref', '--quiet', 'HEAD'])).code === 0 }
}
