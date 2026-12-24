// The commits behind a branch, and the branches and tags there are. Read from this machine only.
import { randomUUID } from 'node:crypto'
import { RpcError } from '../rpc/host.mjs'
import { gitReason, mustGit } from './git.mjs'
import { remoteNames, splitRemoteRef } from './refs.mjs'
import { readUpstream } from './status.mjs'

const PAGE = 50, MAX_PAGE = 200, MAX_REFS = 1000
const FORMAT = '%H%n%aN%n%aE%n%at%n%P%n%(decorate:prefix=,suffix=,separator=%x1f)%n%B'
const CATEGORIES = [['refs/heads/', 'branches'], ['refs/remotes/', 'remote branches'], ['refs/tags/', 'tags']]

const short = oid => oid.slice(0, 7)
/** A ref the way the page draws it; whatever is no branch or tag is a commit. */
function describeRef(id, revision, name = id) {
  const [prefix, category] = CATEGORIES.find(([start]) => id.startsWith(start)) ?? ['', 'commits']
  return { id, name: prefix ? id.slice(prefix.length) : name, revision, category }
}

function decorations(text, revision) {
  const rank = ref => CATEGORIES.findIndex(([, category]) => category === ref.category)
  return text.split('\x1f').map(part => part.replace(/^HEAD -> /, '').replace(/^tag: /, ''))
    .filter(ref => /^refs\/(heads|remotes|tags)\//.test(ref) && !/^refs\/remotes\/[^/]+\/HEAD$/.test(ref))
    .map(ref => describeRef(ref, revision)).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name))
}

// With -z the counts of a commit come after its NUL, so they stand in front of the next one.
const COUNTS = /^\s*(\d+) files? changed(?:, (\d+) insertions?\(\+\))?(?:, (\d+) deletions?\(-\))?[^\n]*\n*/
export function parseLog(text) {
  const items = []
  for (let record of text.split('\0')) {
    const counts = COUNTS.exec(record)
    if (counts) {
      if (items.length) items.at(-1).statistics = { files: +counts[1], insertions: +(counts[2] ?? 0), deletions: +(counts[3] ?? 0) }
      record = record.slice(counts[0].length)
    }
    const [id, author, authorEmail, seconds, parents, refs, ...body] = record.replace(/^\n+/, '').split('\n')
    if (!/^[0-9a-f]{40,64}$/.test(id)) continue
    const message = body.join('\n').replace(/\n$/, '')
    items.push({ id, parentIds: parents ? parents.split(' ') : [], subject: message.split('\n', 1)[0].trim() || '(no commit message)',
      message, displayId: short(id), author: author || undefined, authorEmail: authorEmail || undefined,
      timestamp: Number(seconds) * 1000, references: decorations(refs, id) })
  }
  return items
}

/** Every branch and tag with the commit it leads to. */
export async function listRefs(git, cwd, { query, signal } = {}) {
  const text = await mustGit(git, cwd, ['for-each-ref',
    '--format=%(refname)%00%(objectname)%00%(objecttype)%00%(*objectname)%00%(*objecttype)%00%(symref)%00%(worktreepath)%00',
    ...CATEGORIES.map(([prefix]) => prefix.slice(0, -1))], { signal })
  const wanted = typeof query === 'string' ? query.toLowerCase() : '', found = []
  for (const line of text.split('\0\n').filter(Boolean)) {
    const [name, oid, type, peeled, peeledType, symref, worktreePath] = line.split('\0')
    const revision = type === 'commit' ? oid : peeledType === 'commit' ? peeled : null
    if (symref || !revision || !name.toLowerCase().includes(wanted)) continue
    found.push({ ...describeRef(name, revision), ...(worktreePath ? { worktreePath } : {}) })
  }
  return found
}
export const searchRefs = async (git, cwd, options) => (await listRefs(git, cwd, options)).slice(0, MAX_REFS)

/** The local branches, the current one first, and which of them another workspace has open. */
export async function localBranches(git, cwd, { signal } = {}) {
  const head = await git(cwd, ['symbolic-ref', '--quiet', 'HEAD'], { signal })
  const text = await mustGit(git, cwd, ['for-each-ref',
    '--format=%(refname)%00%(committerdate:unix)%00%(worktreepath)%00', 'refs/heads'], { signal })
  const rows = text.split('\0\n').filter(Boolean).map(line => line.split('\0'))
    .map(([ref, seconds, worktreePath]) => ({ name: ref.slice('refs/heads/'.length), at: Number(seconds) * 1000 || 0, worktreePath }))
  const current = rows.find(row => 'refs/heads/' + row.name === head.stdout.trim())?.name ?? null
  return { current, branches: [...rows].sort((a, b) => (b.name === current) - (a.name === current)).map(row => row.name),
    committedAt: Object.fromEntries(rows.map(row => [row.name, row.at])),
    worktreePaths: Object.fromEntries(rows.filter(row => row.worktreePath).map(row => [row.name, row.worktreePath])) }
}

/**
 * readHistory(git, cwd, params) with memory for paging: a page that names several refs gets a token, and
 * later pages asked with it walk from the same commits even if a branch has moved since.
 */
export function createHistory({ ids = randomUUID } = {}) {
  const pinned = new Map()
  const keyOf = (cwd, refs) => JSON.stringify([cwd, Array.isArray(refs) ? [...new Set(refs)].sort() : refs])
  function pin(entry) {
    const token = ids()
    pinned.set(token, entry)
    if (pinned.size > 32) pinned.delete(pinned.keys().next().value)
    return token
  }

  return async function readHistory(git, cwd, p, { signal } = {}) {
    const options = { signal }, limit = Math.min(MAX_PAGE, Math.max(1, Number.isSafeInteger(p.limit) ? p.limit : PAGE))
    const skip = Number.isSafeInteger(p.skip) && p.skip > 0 ? p.skip : 0
    const refs = p.branchOnly === true ? 'head' : p.refs ?? 'head'
    if (refs !== 'head' && refs !== 'all' && !(Array.isArray(refs) && refs.length <= MAX_REFS &&
        refs.every(ref => typeof ref === 'string' && /^refs\/(heads|remotes|tags)\/[^\s\0-\x1f\x7f~^:?*[\\]+$/.test(ref)))) {
      throw new RpcError('invalid_argument', 'Expected full branch or tag ref names')
    }
    const nothing = { items: [], hasIncomingChanges: false, hasOutgoingChanges: false, hasMore: false, limit, refs }
    const asked = p.branchOnly === true ? undefined : p.historyToken
    const held = asked === undefined ? undefined : pinned.get(asked)
    if (asked !== undefined && held?.key !== keyOf(cwd, refs)) return { ...nothing, historyChanged: true }

    const commit = async ref => {
      const answer = await git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', ref + '^{commit}'], options)
      return answer.code === 0 ? answer.stdout.trim() : null
    }
    const named = async ref => {
      const revision = typeof ref === 'string' && ref.trim() ? await commit(ref.trim()) : null
      if (!revision) return undefined
      const full = await git(cwd, ['rev-parse', '--symbolic-full-name', '--end-of-options', ref.trim()], options)
      return describeRef(full.stdout.split('\n').find(line => line.startsWith('refs/')) ?? ref.trim(), revision)
    }
    const head = await commit('HEAD')
    let currentRef, remoteRef
    if (head) {
      const branch = (await git(cwd, ['symbolic-ref', '--quiet', 'HEAD'], options)).stdout.trim()
      currentRef = branch ? describeRef(branch, head) : describeRef(head, head, short(head))
      const upstream = branch && (await git(cwd, ['for-each-ref', '--format=%(upstream)', branch], options)).stdout.trim()
      if (upstream) remoteRef = await named(upstream)
    }
    const base = await named(p.baseRef)

    // Only what this branch added, unless the base is this very branch or its copy on a remote.
    let range, unpushed
    if (p.branchOnly === true && head && base && base.id !== currentRef.id) {
      const own = base.category === 'remote branches' &&
        splitRemoteRef(base.id, await remoteNames(git, cwd, options)).branch === currentRef.name
      if (!own) range = { baseRef: base }
      if (range && p.branchListOnly !== true) {
        const [behind, ahead] = (await mustGit(git, cwd, ['rev-list', '--left-right', '--count', `${base.revision}...${head}`], options))
          .trim().split(/\s+/).map(Number)
        const { upstreamName } = await readUpstream(git, cwd, options), pushedTo = upstreamName && await commit(upstreamName)
        if (pushedTo) {
          unpushed = new Set((await mustGit(git, cwd, ['rev-list', head, '^' + pushedTo, '^' + base.revision], options)).split('\n').filter(Boolean))
        }
        range = { baseRef: base, ahead, behind, unpushed: unpushed?.size ?? ahead }
      }
    }

    let revisions = head ? [head, ...(range ? ['^' + base.revision] : [])] : [], resolvedRefs, historyToken = asked
    if (held) ({ revisions, resolvedRefs } = held)
    else {
      if (refs !== 'head') {
        const all = await listRefs(git, cwd, options), chosen = refs === 'all' ? all : all.filter(ref => refs.includes(ref.id))
        if (refs !== 'all') resolvedRefs = chosen.map(ref => ref.id).sort()
        revisions = [...new Set([...(refs === 'all' && head ? [head] : []), ...chosen.map(ref => ref.revision)])]
      }
      if (p.refs !== undefined && p.branchOnly !== true) historyToken = pin({ key: keyOf(cwd, refs), revisions, resolvedRefs })
    }
    const echo = { refs, ...(resolvedRefs ? { resolvedRefs } : {}), ...(historyToken ? { historyToken } : {}) }
    if (!revisions.length) return { ...nothing, ...echo }

    let mergeBase
    if (remoteRef && remoteRef.revision !== head) {
      mergeBase = (await git(cwd, ['merge-base', head, remoteRef.revision], options)).stdout.trim() || undefined
    }
    const counted = range && p.branchListOnly !== true
    const log = await git(cwd, ['log', '--no-show-signature', '--no-color', '--encoding=UTF-8', '--format=' + FORMAT, '-z',
      '--topo-order', '--decorate=full', ...(counted ? ['--shortstat'] : []), '--skip=' + skip, '-n' + (limit + 1), '--stdin'],
      { ...options, input: revisions.join('\n') + '\n' })
    if (log.code !== 0) {
      // The commits an earlier page started from can be gone by now; the page then starts over.
      if (held && /bad object|unknown revision|invalid object|bad revision/i.test(log.stderr)) return { ...nothing, ...echo, historyChanged: true }
      throw new RpcError('git_failed', gitReason(log))
    }
    const found = parseLog(log.stdout), items = found.slice(0, limit)
    if (counted) for (const item of items) item.pushed = unpushed ? !unpushed.has(item.id) : false
    return { items, ...echo, currentRef, remoteRef,
      baseRef: base && base.id !== remoteRef?.id && base.id !== currentRef?.id ? base : undefined, mergeBase,
      hasIncomingChanges: Boolean(mergeBase) && remoteRef.revision !== mergeBase,
      hasOutgoingChanges: Boolean(mergeBase) && head !== mergeBase,
      hasMore: found.length > limit, limit, ...(range ? { branch: range } : {}), ...(p.skip === undefined ? {} : { skip }) }
  }
}
