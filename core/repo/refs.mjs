// Branches to start a workspace from: only what is already on this machine.
import { mustGit } from './git.mjs'

export async function remoteNames(git, repoPath, options) {
  return (await mustGit(git, repoPath, ['remote'], options)).split('\n').filter(Boolean)
}

/** Every local and remote-tracking branch, newest commit first. */
export async function listBranches(git, repoPath, options) {
  const text = await mustGit(git, repoPath, ['for-each-ref', '--sort=refname', '--sort=-committerdate',
    '--format=%(refname)%00%(objectname)%00%(symref)', 'refs/heads', 'refs/remotes'], options)
  return text.split('\n').filter(Boolean).map(line => {
    const [ref, oid, symref] = line.split('\0')
    return { ref, oid, symref }
  })
}

/** 'refs/remotes/<remote>/<branch>' → { remote, branch }; a remote's own name may contain slashes. */
export function splitRemoteRef(ref, remotes) {
  const rest = ref.replace(/^refs\/remotes\//, '')
  const remote = remotes.filter(name => rest.startsWith(name + '/')).sort((a, b) => b.length - a.length)[0] ??
    rest.split('/')[0]
  return { remote, branch: rest.slice(remote.length + 1) }
}

/** The branch new work starts from; the short names are the ones the page knows how to read. */
export async function defaultBase(git, repoPath, options) {
  const branches = await listBranches(git, repoPath, options)
  const head = branches.find(({ ref }) => ref === 'refs/remotes/origin/HEAD')
  if (head?.symref) return head.symref.replace(/^refs\/remotes\//, '')
  for (const ref of ['refs/remotes/origin/main', 'refs/remotes/origin/master', 'refs/heads/main', 'refs/heads/master']) {
    if (branches.some(branch => branch.ref === ref)) return ref.replace(/^refs\/(heads|remotes)\//, '')
  }
  if ((await remoteNames(git, repoPath, options)).length) return null
  const configured = await git(repoPath, ['config', '--get', 'init.defaultBranch'], options)
  const current = await git(repoPath, ['symbolic-ref', '--quiet', 'HEAD'], options)
  const candidates = [configured.stdout.trim() && 'refs/heads/' + configured.stdout.trim(), current.stdout.trim()]
  return candidates.find(ref => ref && branches.some(branch => branch.ref === ref)) ?? null
}

// Either the text as typed, or its parts one by one along the name: 'fe/log' finds 'feature/login'.
function matcher(query) {
  const text = query.trim().replace(/[*?[\]\\]/g, '').toLowerCase(), parts = text.split('/').filter(Boolean)
  return name => {
    if (name.includes(text)) return true
    const segments = name.split('/')
    return parts.length > 1 && segments.length === parts.length && parts.every((part, at) => segments[at].includes(part))
  }
}

export async function searchBranches(git, repoPath, { query, limit, remoteOnly }, options) {
  const [branches, remotes] = await Promise.all([listBranches(git, repoPath, options), remoteNames(git, repoPath, options)])
  const matches = matcher(query), found = []
  for (const { ref, symref } of branches) {
    const remote = ref.startsWith('refs/remotes/')
    if ((remoteOnly && !remote) || (remote && symref) || !matches(ref.replace(/^refs\/(heads|remotes)\//, '').toLowerCase())) continue
    found.push({ refName: ref, localBranchName: remote ? splitRemoteRef(ref, remotes).branch : ref.slice('refs/heads/'.length) })
    if (found.length > limit) break
  }
  const page = found.slice(0, limit)
  return { refs: page.map(row => row.refName), refDetails: page, truncated: found.length > limit,
    ...(remoteOnly ? { namespace: 'remote' } : {}) }
}
