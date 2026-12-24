// Fetching, pulling and pushing with the user's own git: its settings, its credential helpers, its ssh.
// Murcott holds no credentials and asks for none; what needs a question answered fails in git's words.
// Pulling only fast-forwards, pushing never forces.
import { access } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { WRITE_TIMEOUT, mustGit } from './git.mjs'
import { alone } from './index.mjs'
import { remoteNames } from './refs.mjs'
import { pausedOperation } from './status.mjs'

const refuse = message => { throw new RpcError('git_refused', message) }

/** What git said, as it said it: with `fatal:`, `remote:` and `! [rejected]`, by which the page finds the
 *  reason, but without its advice, its progress and any password in an address. */
export function remoteReason({ code, stderr, stdout = '', stopped }, what) {
  const lines = (stderr.trim() ? stderr : stdout).split('\n').map(line => line.split('\r').at(-1).trimEnd())
    .filter(line => line.trim() && !/^(hint:|From |To |remote:\s*$)/.test(line))
  const text = lines.join('\n').replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/@:]*:[^\s/]*@/gi, '$1').replace(/(https?:\/\/)[^\s/@]+@/gi, '$1')
  if (stopped === 'timeout') return `fatal: ${what} did not finish in time and was stopped.` + (text ? '\n' + text.slice(-2000) : '')
  return text ? text.slice(-4000) : `fatal: git ended with code ${code} and gave no reason.`
}
async function network(git, root, args, what) {
  const answer = await git.run(root, args, { timeout: WRITE_TIMEOUT, lazy: true })
  if (answer.code !== 0 || answer.stopped) refuse(remoteReason(answer, what))
  return answer
}

const branchOf = async (git, root) => (await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).stdout.trim() || null
const setting = async (git, root, key) => (await git(root, ['config', '--get', key])).stdout.replace(/\n$/, '') || null
const hasRef = async (git, root, ref) => (await git(root, ['show-ref', '--verify', '--quiet', ref])).code === 0

/** The page may name a branch on one of the remotes that are set up, and never an address. */
async function checkTarget(git, root, target) {
  const { remoteName: remote, branchName: branch } = target
  if (typeof remote !== 'string' || !(await remoteNames(git, root)).includes(remote)) refuse('This remote is not set up in this repository.')
  if (typeof branch !== 'string' || branch.startsWith('-') || (await git(root, ['check-ref-format', 'refs/heads/' + branch])).code !== 0) {
    refuse('This branch name is invalid.')
  }
  return { remote, branch }
}

/** The branch this one is compared with in the page (readUpstream): { remote, branch, ref }. */
async function followed(git, root, pushTarget) {
  if (pushTarget) {
    const { remote, branch } = await checkTarget(git, root, pushTarget)
    return { remote, branch, ref: `refs/remotes/${remote}/${branch}` }
  }
  const own = await branchOf(git, root)
  if (!own) refuse('This workspace is on a commit without a branch, so there is nothing to pull into. Switch to a branch first.')
  const [remote = '', source = '', ref = ''] = (await mustGit(git, root, ['for-each-ref',
    '--format=%(refname)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)', 'refs/heads/' + own]))
    .split('\n').map(line => line.split('\0')).find(([name]) => name === 'refs/heads/' + own)?.slice(1) ?? []
  const published = 'refs/remotes/origin/' + own
  if ((!ref || (ref.startsWith('refs/remotes/origin/') && ref !== published)) && await hasRef(git, root, published)) {
    return { remote: 'origin', branch: own, ref: published }
  }
  if (!ref) refuse('Branch has no upstream. Publish the branch first.')
  return { remote, branch: source.replace(/^refs\/heads\//, ''), ref }
}
const fetchBranch = (git, root, { remote, branch, ref }) => remote === '.' ? null
  : network(git, root, ['fetch', '--end-of-options', remote, `+refs/heads/${branch}:${ref}`], 'The fetch')

/** What `git fetch` does by itself, or only the branch the page names. */
export async function fetchRemote(git, root, { pushTarget }) {
  if (pushTarget) await fetchBranch(git, root, await followed(git, root, pushTarget))
  else await network(git, root, ['fetch'], 'The fetch')
  return { ok: true }
}

async function noPausedOperation(git, root, verb) {
  const paused = await pausedOperation(git, root)
  if (paused !== 'unknown') refuse(`Finish or abort the ${paused} in progress before ${verb}.`)
  // Half of a patch series is applied; git itself would let both through.
  const am = await git(root, ['rev-parse', '--git-path', 'rebase-apply/applying'])
  if (am.code === 0 && await access(path.resolve(root, am.stdout.replace(/\n$/, ''))).then(() => true, () => false)) {
    refuse(`Finish or abort the git am in progress before ${verb}.`)
  }
}

/** Fetches first and then moves the branch forward, or leaves it alone where that takes a merge. */
export async function pull(git, root, { pushTarget }) {
  await noPausedOperation(git, root, 'pulling')
  const source = await followed(git, root, pushTarget)
  await fetchBranch(git, root, source)
  return alone(root, false, async () => {
    // It may have been switched while the network was slow.
    if ((await followed(git, root, pushTarget)).ref !== source.ref) refuse('This workspace has changed to another branch in the meantime, so nothing was pulled.')
    const answer = await git.run(root, ['merge', '--ff-only', '--end-of-options', source.ref], { timeout: WRITE_TIMEOUT, lazy: true })
    if (answer.code !== 0 || answer.stopped) {
      const reason = remoteReason(answer, 'The pull')
      refuse(/not possible to fast-forward/i.test(reason) ? reason +
        `\nBoth this branch and ${source.ref.replace(/^refs\/(remotes|heads)\//, '')} have new commits. Merge or rebase them in a terminal.` : reason)
    }
    // The user's own `merge.autoStash`: git counts this as done.
    return { ok: true, autostashConflict: /Applying autostash resulted in conflicts/.test(answer.stderr) }
  })
}

/** Where a plain push goes: { remote, branch, follow }; `follow` when the branch is to follow it from now on. */
async function pushPlace(git, root) {
  const own = await branchOf(git, root)
  if (!own) refuse('This workspace is on a commit without a branch, so there is nothing to push. Create a branch first.')
  const names = await remoteNames(git, root)
  if (!names.length) refuse('This repository has no remote to push to. Add one in a terminal with git remote add.')
  const [ownPush, defaultPush, tracked, merge, base] = await Promise.all([`branch.${own}.pushRemote`, 'remote.pushDefault',
    `branch.${own}.remote`, `branch.${own}.merge`, `branch.${own}.base`].map(key => setting(git, root, key)))
  const follows = tracked && tracked !== '.' ? tracked : null
  const remote = ownPush ?? defaultPush ?? follows ?? (names.length === 1 ? names[0] : 'origin')
  if (!names.includes(remote)) refuse(`The remote '${remote}' is not set up in this repository.`)
  const source = follows ? merge?.replace(/^refs\/heads\//, '') : null
  // A branch that follows one of another name mostly was started from it (origin/main): pushing there
  // would put unreviewed work on it. It gets a branch of its own name, unless that one is not a base.
  if (source && source !== own && follows === remote) {
    const head = (await git(root, ['symbolic-ref', '--quiet', `refs/remotes/${remote}/HEAD`])).stdout.trim()
    const isBase = head === `refs/remotes/${remote}/${source}` || ['main', 'master'].includes(source) ||
      [source, `${remote}/${source}`, `refs/remotes/${remote}/${source}`].includes(base)
    if (!isBase) {
      refuse(`Refusing to push '${own}' to '${remote}/${source}' because the tracked branch name does not match. Push it from a terminal, or change the branch it follows.`)
    }
  }
  return { remote, branch: own, follow: !source || (source !== own && follows === remote) }
}

export async function push(git, root, { pushTarget, forceWithLease }) {
  if (forceWithLease) refuse('Murcott does not force a push. If the remote branch really is to be replaced, use git push --force-with-lease in a terminal.')
  await noPausedOperation(git, root, 'pushing')
  const { remote, branch, follow } = pushTarget ? { ...await checkTarget(git, root, pushTarget), follow: true } : await pushPlace(git, root)
  await network(git, root, ['push', ...(follow ? ['--set-upstream'] : []), '--end-of-options', remote, 'HEAD:refs/heads/' + branch], 'The push')
  return { ok: true }
}
