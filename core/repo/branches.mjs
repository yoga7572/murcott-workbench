// Moving a worktree to another branch or commit, and making branches. Git decides whether the changes
// in the worktree allow it; when it refuses, its own words go to the page.
import { RpcError } from '../rpc/host.mjs'
import { gitReason, mustGit } from './git.mjs'
import { COMMIT_TIMEOUT, alone } from './index.mjs'
import { remoteNames, splitRemoteRef } from './refs.mjs'

const invalid = message => new RpcError('invalid_argument', message)
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i
// The page offers to go to that branch instead.
const collision = name => new RpcError('branch_exists', `A local branch named ${name} already exists. Switch to that branch instead.`, { existingBranch: name })

async function checkName(git, root, name) {
  const fine = typeof name === 'string' && name !== 'HEAD' && !name.startsWith('-') && !name.includes('\0') &&
    (await git(root, ['check-ref-format', 'refs/heads/' + name])).code === 0
  if (!fine) throw invalid('This branch name is invalid. Choose a different name.')
}
const currentBranch = async (git, root) => (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim() || null
const headOf = async (git, root) => (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])).stdout.trim() || undefined
const hasBranch = async (git, root, name) => (await git(root, ['show-ref', '--verify', '--quiet', 'refs/heads/' + name])).code === 0

/** Where the page wants to go: { branch, args } for `git switch`. */
async function resolveTarget(git, root, target) {
  const { kind, name } = target ?? {}
  if (!['local', 'remote', 'new'].includes(kind) || typeof name !== 'string') throw invalid('Invalid branch')
  if (kind !== 'remote') await checkName(git, root, name)
  if (kind === 'new') {
    if (await hasBranch(git, root, name)) throw collision(name)
    return { branch: name, args: ['-c', name] }
  }
  const gone = () => new RpcError('branch_not_found', 'This branch is no longer available. Refresh the branch list and choose another branch.')
  if (kind === 'local') {
    if (!await hasBranch(git, root, name)) throw gone()
    return { branch: name, args: ['--no-guess', name] }
  }
  const full = 'refs/remotes/' + name.replace(/^refs\/remotes\//, '')
  const rows = (await mustGit(git, root, ['for-each-ref', '--format=%(refname)%00%(upstream)%00%(symref)', 'refs/heads', 'refs/remotes']))
    .split('\n').filter(Boolean).map(line => line.split('\0'))
  if (!rows.some(([ref, , symref]) => ref === full && !symref)) throw gone()
  const follower = rows.find(([ref, upstream]) => ref.startsWith('refs/heads/') && upstream === full)?.[0].slice('refs/heads/'.length)
  if (follower) return { branch: follower, args: ['--no-guess', follower] }
  const { branch } = splitRemoteRef(full, await remoteNames(git, root))
  await checkName(git, root, branch)
  if (await hasBranch(git, root, branch)) throw collision(branch)
  return { branch, args: ['--track', '-c', branch, full] }
}

/** Commits made without a branch are hard to find again once the worktree has left them. */
async function keepLooseCommits(git, root) {
  if (await currentBranch(git, root)) return
  const loose = await git(root, ['rev-list', '-n1', 'HEAD', '--not', '--branches', '--remotes', '--tags'])
  if (loose.code === 0 && loose.stdout.trim()) {
    throw new RpcError('loose_commits', 'The commits made here are on no branch and would be hard to find again. Create a branch for them first.')
  }
}

// It ends where it was asked to although a hook or a file made git complain: the move itself has happened.
async function move(git, root, args, arrived) {
  const answer = await git.run(root, ['switch', ...args], { timeout: COMMIT_TIMEOUT, lazy: true })
  if (answer.code === 0) return null
  const reason = answer.stopped === 'timeout' ? 'Git did not finish in time.' : gitReason(answer)
  if (await arrived()) return reason
  throw new RpcError('git_refused', reason)
}

/** → { ok, branch, head, warning? } */
export function switchBranch(git, root, target) {
  return alone(root, false, async () => {
    const { branch, args } = await resolveTarget(git, root, target)
    if (target.kind !== 'new') await keepLooseCommits(git, root)
    const warning = await move(git, root, args, async () => await currentBranch(git, root) === branch)
    return { ok: true, branch, head: await headOf(git, root),
      ...(warning ? { warning: `Switched to ${branch}, but git reported a problem: ${warning}` } : {}) }
  })
}

/** A branch by name, or with `detached` one commit without a branch. */
export async function checkout(git, root, { branch, detached }) {
  if (detached !== true) {
    const { warning, ...done } = await switchBranch(git, root, { kind: 'local', name: branch })
    if (warning) throw new RpcError('switched_with_warning', warning, { outcome: 'landed-with-warning' })
    return { ok: true, branch: done.branch }
  }
  if (typeof branch !== 'string' || !OID.test(branch)) throw invalid('Expected a full git object id for detached checkout')
  const oid = branch.toLowerCase()
  return alone(root, false, async () => {
    await keepLooseCommits(git, root)
    const warning = await move(git, root, ['--detach', oid], async () => await headOf(git, root) === oid && !await currentBranch(git, root))
    if (warning) throw new RpcError('switched_with_warning', 'The commit is checked out, but git reported a problem: ' + warning, { outcome: 'landed-with-warning' })
    return { ok: true, branch: oid }
  })
}

/** Only makes it; the worktree stays where it is. */
export async function createBranch(git, root, { name, startPoint }) {
  if (typeof startPoint !== 'string' || !OID.test(startPoint)) throw invalid('Expected a full git object id')
  await checkName(git, root, name)
  if (await hasBranch(git, root, name)) throw collision(name)
  await mustGit(git, root, ['branch', '--no-track', '--', name, startPoint + '^{commit}'])
  return { outcome: 'landed', branch: name, commitId: startPoint.toLowerCase() }
}
