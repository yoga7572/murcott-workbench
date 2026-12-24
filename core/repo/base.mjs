// What a new workspace starts from: the name its branch gets, and the newest state of its starting point.
import { RpcError } from '../rpc/host.mjs'
import { gitReason } from './git.mjs'
import { branchPrefix } from './lib/repo-lib.generated.mjs'
import { remoteNames, splitRemoteRef } from './refs.mjs'

// Nobody wants to wait minutes for a name server before a folder appears.
export const FETCH_TIMEOUT = 30_000

/** → the prefix, '' where none is set or git has no user name to take. One git would refuse is refused before anything is made. */
export async function prefixOf(git, repoPath, { branchPrefix: kind = 'none', branchPrefixCustom = '' } = {}) {
  if (kind === 'custom') {
    const prefix = branchPrefix.normalizeBranchPrefix(String(branchPrefixCustom))
    if (branchPrefix.getBranchPrefixIssue(prefix)) {
      throw new RpcError('invalid_branch_prefix', `The branch prefix "${prefix}" has characters git does not allow. Change it in Settings, Git.`)
    }
    return prefix
  }
  if (kind !== 'git-username') return ''
  for (const key of ['github.user', 'user.username']) {
    const found = (await git(repoPath, ['config', '--get', key])).stdout.trim().replace(/@.*$/, '')
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(found) && !branchPrefix.getBranchPrefixIssue(found)) return found
  }
  return ''
}

/**
 * Brings the one branch behind `base` up to date. → null when it is, or when it is not a remote's; else a
 * sentence that says what the workspace starts from instead. Nothing else of the remote is touched.
 */
export async function refreshBase(git, repoPath, ref, { timeout = FETCH_TIMEOUT } = {}) {
  if (!ref.startsWith('refs/remotes/')) return null
  const remotes = await remoteNames(git, repoPath), { remote, branch } = splitRemoteRef(ref, remotes)
  if (!remotes.includes(remote) || branch === 'HEAD') return null
  const answer = await git.run(repoPath, ['-c', 'gc.auto=0', '-c', 'maintenance.auto=false', 'fetch', '--no-tags', '--no-write-fetch-head',
    '--no-recurse-submodules', '--end-of-options', remote, `+refs/heads/${branch}:${ref}`], { timeout })
    .catch(error => ({ code: -1, stderr: error.message }))
  if (answer.code === 0 && !answer.stopped) return null
  const [commit = '', date = ''] = (await git(repoPath, ['log', '-1', '--format=%h%x00%cs', ref])).stdout.trim().split('\0')
  const why = answer.stopped ? 'it did not answer in time' : gitReason(answer).split('\n')[0].replace(/[a-z][a-z0-9+.-]*:\/\/[^\s'"]*@/gi, '')
  return `${remote}/${branch} could not be fetched (${why}). The workspace starts from the copy on this computer, ${commit} of ${date}, which may be out of date.`
}
