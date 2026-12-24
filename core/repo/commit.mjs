// One commit seen by itself: which files it changed, both sides of each, and which commit every line
// of a file comes from. Reads only.
import { RpcError } from '../rpc/host.mjs'
import { absent, describeDiff, parseChangeList, storedSide } from './compare.mjs'
import { looksBinary } from './files.mjs'
import { gitReason } from './git.mjs'
import { relativePath } from './paths.mjs'

const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i
const BLAME_TIMEOUT = 110_000, BLAME_TEXT = 10 * 1024 * 1024

/** Against its first parent; failures are part of the answer, which the page draws in place of the list. */
export async function compareCommit(git, cwd, commitId, options = {}) {
  const summary = { commitOid: '', parentOid: null, compareRef: String(commitId ?? ''), baseRef: 'parent', changedFiles: 0 }
  const unknown = () => ({ summary: { ...summary, status: 'invalid-commit',
    errorMessage: `Commit ${summary.compareRef} could not be resolved in this repository.` }, entries: [] })
  if (typeof commitId !== 'string' || !OID.test(commitId)) return unknown()
  const listed = await git(cwd, ['rev-list', '--parents', '-n', '1', '--no-walk=unsorted', '--end-of-options', commitId + '^{commit}'], options)
  if (listed.code !== 0) return unknown()
  const [commitOid, parentOid = null] = listed.stdout.trim().split(/\s+/)
  Object.assign(summary, { commitOid, parentOid, compareRef: commitOid.slice(0, 7), baseRef: parentOid ? parentOid.slice(0, 7) : 'empty tree' })
  const flags = ['-r', '--raw', '--numstat', '-z', '-M', '-C', '--no-ext-diff', '--no-textconv']
  // The first commit has no parent: everything in it is new.
  const answer = await git(cwd, parentOid ? ['diff-tree', ...flags, parentOid, commitOid] : ['diff-tree', '--root', '--no-commit-id', ...flags, commitOid], options)
  if (answer.code !== 0) return { summary: { ...summary, status: 'error', errorMessage: gitReason(answer) }, entries: [] }
  const entries = parseChangeList(answer.stdout)
  return { summary: { ...summary, changedFiles: entries.length, status: 'ready' }, entries }
}

export async function diffCommitFile(git, root, p, options = {}) {
  const file = relativePath(p.filePath), old = p.oldPath ? relativePath(p.oldPath) : file
  for (const oid of [p.commitOid, ...(p.parentOid == null ? [] : [p.parentOid])]) {
    if (typeof oid !== 'string' || !OID.test(oid)) throw new RpcError('invalid_argument', 'Invalid commit')
  }
  const [left, right] = await Promise.all([p.parentOid ? storedSide(git, root, p.parentOid, old, options) : absent,
    storedSide(git, root, p.commitOid, file, options)])
  return describeDiff(left, right, file, false)
}

/** Parses `git blame --incremental`; what is said about a commit comes with its first record only. */
export function parseBlame(text) {
  const commits = [], known = new Map(), records = []
  let at = null
  for (const line of text.split('\n')) {
    if (!at) {
      const head = /^([0-9a-f]{40}|[0-9a-f]{64}) \d+ (\d+) (\d+)$/.exec(line)
      if (!head) continue
      if (!known.has(head[1])) { known.set(head[1], commits.length); commits.push({ oid: head[1], author: '', authorEmail: '', authorTime: 0, summary: '' }) }
      at = { index: known.get(head[1]), start: Number(head[2]), count: Number(head[3]) }
      continue
    }
    const space = line.indexOf(' '), key = space < 0 ? line : line.slice(0, space), value = space < 0 ? '' : line.slice(space + 1)
    const commit = commits[at.index]
    if (key === 'author') commit.author = value
    else if (key === 'author-mail') commit.authorEmail = value.replace(/^<|>$/g, '')
    else if (key === 'author-time') commit.authorTime = Number(value) * 1000
    else if (key === 'summary') commit.summary = value
    else if (key === 'filename') { records.push([at.start, at.count, at.index]); at = null }
  }
  return { commits, ranges: records.sort((a, b) => a[0] - b[0]).flat() }
}

/** The file as the last commit has it; the page works out itself what was edited since. */
export async function blame(git, cwd, p, options = {}) {
  const unavailable = { kind: 'unavailable' }, file = relativePath(p.filePath)
  const head = await git(cwd, ['rev-parse', '--is-shallow-repository', '--verify', '--quiet', 'HEAD^{commit}'], options)
  const [shallow, oid] = head.stdout.split('\n')
  if (head.code !== 0 || !oid) return unavailable
  // Fetching the missing history changes the answer but not HEAD.
  const headOid = shallow === 'true' ? oid + '+shallow' : oid
  if (p.knownHeadOid === headOid) return { kind: 'unchanged' }
  const listed = await git(cwd, ['--literal-pathspecs', 'ls-tree', '-z', oid, '--', file], options)
  const entry = /^(\d+) blob (\S+)\t/.exec(listed.stdout)
  if (listed.code !== 0) return unavailable
  if (!entry) return { kind: 'untracked' }
  try {
    const args = ['blame', '--encoding=UTF-8', '--root', '--incremental', '--no-textconv', oid, '--', file]
    const limits = { ...options, timeout: BLAME_TIMEOUT, maxOutput: 4 * BLAME_TEXT }
    const [text, first] = await Promise.all([
      git(cwd, ['cat-file', 'blob', entry[2]], { ...options, encoding: 'buffer', maxOutput: BLAME_TEXT }), git(cwd, args, limits)])
    // `blame.ignoreRevsFile` in the user's settings may name a file that this repository does not have.
    const lines = first.code !== 0 && /could not open object name list/.test(first.stderr)
      ? await git(cwd, args, { ...limits, userConfig: false }) : first
    if (text.code !== 0 || lines.code !== 0 || looksBinary(text.stdout)) return unavailable
    return { kind: 'ready', headOid, headText: text.stdout.toString('utf8'), ...parseBlame(lines.stdout) }
  } catch (error) {
    if (error.code === 'git_output_too_large') return { kind: 'too-large' }
    throw error
  }
}
