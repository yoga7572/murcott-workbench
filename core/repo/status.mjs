// Which files changed in one worktree, and how far its branch is from its upstream. Local reads only.
import { constants } from 'node:fs'
import { access, open, readFile } from 'node:fs/promises'
import path from 'node:path'
import { adminDir, indexObservation, runIdentity } from './operation-state.mjs'
import { gitReason, mustGit } from './git.mjs'

// The page shows "too many changes" past this many rows.
export const STATUS_LIMIT = 1000
const COUNTED_UNTRACKED = 200, COUNTED_BYTES = 2 * 1024 * 1024
const letters = { M: 'modified', T: 'modified', A: 'added', D: 'deleted', R: 'renamed', C: 'copied' }
const conflicts = { UU: 'both_modified', AA: 'both_added', DD: 'both_deleted', AU: 'added_by_us',
  UA: 'added_by_them', DU: 'deleted_by_us', UD: 'deleted_by_them' }

function submodule(field, letter) {
  return field[0] === 'S' ? { submodule: { commitChanged: field[1] === 'C' || (field === 'S...' && letter === 'M'),
    trackedChanges: field[2] === 'M', untrackedChanges: field[3] === 'U' } } : {}
}

/** Parses `git status --porcelain=v2 --branch -z`. */
export function parseStatus(text) {
  const out = { entries: [], ignoredPaths: [] }
  const fields = text.split('\0')
  for (let at = 0; at < fields.length; at += 1) {
    const line = fields[at], kind = line[0]
    if (kind === '#') {
      const [, key, ...rest] = line.split(' '), value = rest.join(' ')
      if (key === 'branch.oid') out.head = value
      else if (key === 'branch.head' && value !== '(detached)') out.branch = 'refs/heads/' + value
      else if (key === 'branch.upstream') out.upstreamName = value
      else if (key === 'branch.ab') {
        const [ahead, behind] = rest.map(count => Math.abs(Number(count)))
        out.counts = { ahead, behind }
      }
    } else if (kind === '1' || kind === '2') {
      const parts = line.split(' '), [, xy, sub] = parts
      const name = parts.slice(kind === '1' ? 8 : 9).join(' ')
      const oldPath = kind === '2' ? { oldPath: fields[++at] } : {}
      for (const [letter, area] of [[xy[0], 'staged'], [xy[1], 'unstaged']]) {
        if (letter !== '.') out.entries.push({ path: name, status: letters[letter] ?? 'modified', area, ...oldPath,
          indexOid: parts[7], ...submodule(sub, letter) })
      }
    } else if (kind === 'u') {
      const parts = line.split(' ')
      out.entries.push({ path: parts.slice(10).join(' '), area: 'unstaged',
        status: parts[1] === 'DD' || parts[6] === '000000' ? 'deleted' : 'modified',
        conflictKind: conflicts[parts[1]], conflictStatus: 'unresolved' })
    } else if (kind === '?') out.entries.push({ path: line.slice(2), status: 'untracked', area: 'untracked' })
    else if (kind === '!') out.ignoredPaths.push(line.slice(2))
  }
  return out
}

/** Parses `git diff --numstat -z`: path → { added, removed }; binary files are left out. */
export function parseNumstat(text) {
  const stats = new Map(), fields = text.split('\0')
  for (let at = 0; at < fields.length; at += 1) {
    const match = /^(\d+|-)\t(\d+|-)\t([^]*)$/.exec(fields[at])
    if (!match) continue
    // A rename leaves the name empty and puts the old and the new one in the next two fields.
    const name = match[3] || fields[at += 2]
    if (match[1] !== '-') stats.set(name, { added: Number(match[1]), removed: Number(match[2]) })
  }
  return stats
}

async function countLines(file) {
  let handle
  try {
    // Neither a link to somewhere else nor a pipe that would keep us waiting.
    handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const info = await handle.stat()
    if (!info.isFile() || info.size > COUNTED_BYTES) return {}
    const bytes = await handle.readFile()
    if (bytes.subarray(0, 8000).includes(0)) return {}
    let added = 0
    for (const byte of bytes) if (byte === 10) added += 1
    return { added: added + (bytes.length && bytes.at(-1) !== 10 ? 1 : 0), removed: 0 }
  } catch { return {} } finally { await handle?.close() }
}

async function addLineCounts(git, cwd, entries, options) {
  for (const [area, flags] of [['staged', ['--cached']], ['unstaged', []]]) {
    if (!entries.some(entry => entry.area === area)) continue
    const answer = await git(cwd, ['diff', '--numstat', '-z', '-M', '--no-ext-diff', '--no-textconv', ...flags], options)
    if (answer.code !== 0) continue
    const stats = parseNumstat(answer.stdout)
    for (const entry of entries) if (entry.area === area && !entry.conflictKind) Object.assign(entry, stats.get(entry.path))
  }
  const untracked = entries.filter(entry => entry.area === 'untracked').slice(0, COUNTED_UNTRACKED)
  for (const entry of untracked) Object.assign(entry, await countLines(path.join(cwd, entry.path)))
}

const exists = file => access(file).then(() => true, () => false)
/** The merge, rebase or the like this worktree is in the middle of; 'unknown' when it is in none. */
export async function pausedOperation(git, cwd, options) {
  const answer = await git(cwd, ['rev-parse', '--absolute-git-dir'], options)
  if (answer.code !== 0) return 'unknown'
  const at = name => path.join(answer.stdout.replace(/\n$/, ''), name)
  if (await exists(at('MERGE_HEAD'))) return 'merge'
  if (await exists(at('rebase-merge'))) return 'rebase'
  if (await exists(at('rebase-apply'))) return await exists(at('rebase-apply/applying')) ? 'unknown' : 'rebase'
  if (await exists(at('CHERRY_PICK_HEAD'))) return 'cherry-pick'
  if (await exists(at('REVERT_HEAD'))) return 'revert'
  const todo = await readFile(at('sequencer/todo'), 'utf8').catch(() => '')
  const command = /^\s*(pick|p|revert)\s/.exec(todo)?.[1]
  return command ? command === 'revert' ? 'revert' : 'cherry-pick' : 'unknown'
}

const none = { hasUpstream: false, ahead: 0, behind: 0 }
async function compareWith(git, cwd, ref, upstreamName, options) {
  const answer = await git(cwd, ['rev-list', '--left-right', '--count', 'HEAD...' + ref, '--'], options)
  if (answer.code !== 0) return none
  const [ahead, behind] = answer.stdout.trim().split(/\s+/).map(Number)
  return { hasUpstream: true, upstreamName, ahead, behind }
}
const hasRef = async (git, cwd, ref, options) =>
  (await git(cwd, ['show-ref', '--verify', '--quiet', ref], options)).code === 0

/** Ahead and behind, from the refs already on this machine. */
export async function readUpstream(git, cwd, { pushTarget, signal } = {}) {
  const options = { signal }
  if (pushTarget?.remoteName && pushTarget.branchName) {
    const name = pushTarget.remoteName + '/' + pushTarget.branchName, ref = 'refs/remotes/' + name
    return await hasRef(git, cwd, ref, options) ? compareWith(git, cwd, ref, name, options) : none
  }
  const head = await git(cwd, ['symbolic-ref', '--quiet', 'HEAD'], options)
  const branch = head.stdout.trim().replace(/^refs\/heads\//, '')
  if (head.code !== 0 || !branch) return none
  const configured = (await mustGit(git, cwd,
    ['for-each-ref', '--format=%(refname)%00%(upstream)%00%(upstream:short)', 'refs/heads/' + branch], options))
    .split('\n').map(line => line.split('\0')).find(([name]) => name === 'refs/heads/' + branch)
  // A branch that follows origin/main but was published under its own name is compared with its own name.
  const [, upstream = '', short = ''] = configured ?? []
  const own = 'refs/remotes/origin/' + branch
  if ((!upstream || (upstream.startsWith('refs/remotes/origin/') && upstream !== own)) && await hasRef(git, cwd, own, options)) {
    return compareWith(git, cwd, own, 'origin/' + branch, options)
  }
  return upstream && await hasRef(git, cwd, upstream, options) ? compareWith(git, cwd, upstream, short, options) : none
}

export async function readStatus(git, cwd, params = {}, signal) {
  const options = { signal }
  const conflictOperation = await pausedOperation(git, cwd, options)
  const dir = conflictOperation !== 'unknown' ? await adminDir(git, cwd, options) : null
  const earlier = dir && await runIdentity(dir, conflictOperation)
  const indexBefore = conflictOperation === 'rebase' ? await indexObservation(dir) : null
  const answer = await git(cwd, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all',
    ...(params.includeIgnored ? ['--ignored=matching'] : [])], options)
  // An empty list with a reason; without the reason it would read as "nothing changed".
  if (answer.code !== 0) return { entries: [], conflictOperation, readError: gitReason(answer) }
  const { entries: found, head, branch, upstreamName, counts, ignoredPaths } = parseStatus(answer.stdout)
  const over = found.length > STATUS_LIMIT
  // Staged and conflicted rows decide whether a commit is possible, so the limit never hides those.
  const entries = over ? found.filter((entry, at) => at < STATUS_LIMIT || entry.area === 'staged' || entry.conflictKind) : found
  if (params.includeLineStats !== false) await addLineCounts(git, cwd, entries, options)
  let upstreamStatus
  if (params.includeUpstreamStatus !== false) {
    const own = branch && upstreamName === 'origin/' + branch.replace(/^refs\/heads\//, '')
    upstreamStatus = own && counts ? { hasUpstream: true, upstreamName, ...counts } : await readUpstream(git, cwd, { signal })
  }
  const stable = earlier && earlier === await runIdentity(dir, conflictOperation) ? earlier : null
  const observed = stable && indexBefore && indexBefore === await indexObservation(dir)
  return { entries, conflictOperation, head, branch, upstreamStatus,
    ...(dir ? { operationRunIdentity: stable } : {}), ...(observed ? { rebaseIndexObservation: indexBefore } : {}),
    ...(params.includeIgnored ? { ignoredPaths } : {}), ...(over ? { didHitLimit: true, statusLength: found.length } : {}) }
}
