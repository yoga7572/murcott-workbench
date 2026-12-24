// What a branch changed since it left its base, and the two sides of one file. Local objects only:
// nothing is fetched, and no diff driver, filter or text converter from the repository is run.
import { lstat, readlink, realpath } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { ANSWER_LIMIT, PREVIEWS, extension, looksBinary, readRegular } from './files.mjs'
import { gitReason, mustGit } from './git.mjs'
import { confine, isMissing, relativePath } from './paths.mjs'
import { parseNumstat } from './status.mjs'

const SIDE_LIMIT = 10 * 1024 * 1024
// What the page is prepared to draw.
const MAX_LINES = 120_000, MAX_CHARACTERS = 6_000_000
const changes = { A: 'added', D: 'deleted', R: 'renamed', C: 'copied' }

/** Parses `git diff --raw --numstat -z`: all the raw records, then all the counts. */
export function parseChangeList(text) {
  const fields = text.split('\0'), entries = []
  let at = 0
  while (fields[at]?.startsWith(':')) {
    const code = fields[at].split(' ')[4][0]
    const oldPath = code === 'R' || code === 'C' ? { oldPath: fields[++at] } : {}
    entries.push({ path: fields[++at], status: changes[code] ?? 'modified', ...oldPath })
    at += 1
  }
  const counts = parseNumstat(fields.slice(at).join('\0'))
  return entries.map(entry => ({ ...entry, ...counts.get(entry.path) }))
}

const commitOf = (git, cwd, ref, options) =>
  git(cwd, ['rev-parse', '--verify', '--quiet', '--end-of-options', ref + '^{commit}'], options)

// A branch before a tag of the same name; with a slash in it, a remote's branch before a local one.
async function resolveBase(git, cwd, name, options) {
  const candidates = name.startsWith('refs/') ? [name]
    : [...(name.includes('/') ? ['refs/remotes/' + name] : []), 'refs/heads/' + name, name]
  for (const ref of candidates) {
    const answer = await commitOf(git, cwd, ref, options)
    if (answer.code === 0) return answer.stdout.trim()
  }
  return null
}

/** Failures are part of the answer: the page draws `status` and `errorMessage` in place of the list. */
export async function compareBranch(git, cwd, baseRef, options = {}) {
  const branch = (await git(cwd, ['branch', '--show-current'], options)).stdout.trim()
  const summary = { baseRef, baseOid: null, compareRef: branch || 'HEAD', headOid: null, mergeBase: null, changedFiles: 0, status: 'loading' }
  const stop = (status, errorMessage) => ({ summary: { ...summary, status, errorMessage }, entries: [] })
  const ready = (entries, commitsAhead, commitsBehind) =>
    ({ summary: { ...summary, changedFiles: entries.length, status: 'ready', commitsAhead, commitsBehind }, entries })

  const head = await commitOf(git, cwd, 'HEAD', options)
  if (head.code > 1) return stop('error', gitReason(head))
  summary.baseOid = await resolveBase(git, cwd, baseRef, options)
  if (head.code === 1) {
    return summary.baseOid ? ready([], 0, 0)
      : stop('unborn-head', 'This branch does not have a committed HEAD yet, so compare-to-base is unavailable.')
  }
  summary.headOid = head.stdout.trim()
  if (!summary.baseOid) return stop('invalid-base', `Base ref ${baseRef} could not be resolved in this repository.`)
  const { baseOid, headOid } = summary

  const shared = await git(cwd, ['merge-base', baseOid, headOid], options)
  if (shared.code !== 0) {
    return stop('no-merge-base', `This branch and ${baseRef} do not share a merge base, so compare-to-base is unavailable.`)
  }
  summary.mergeBase = shared.stdout.trim()
  if (baseOid === headOid) return ready([], 0, 0)
  const [list, count] = await Promise.all([
    git(cwd, ['diff', '--raw', '--numstat', '-z', '-M', '-C', '--no-ext-diff', '--no-textconv', summary.mergeBase, headOid, '--'], options),
    git(cwd, ['rev-list', '--left-right', '--count', baseOid + '...' + headOid, '--'], options)
  ])
  if (list.code !== 0 || count.code !== 0) return stop('error', gitReason(list.code !== 0 ? list : count))
  const [behind, ahead] = count.stdout.trim().split(/\s+/).map(Number)
  return ready(parseChangeList(list.stdout), ahead, behind)
}

// One side of a diff: { content, binary, exists, tooLarge }.
export const absent = { content: '', binary: false, exists: false }
const tooLarge = { content: '', binary: true, exists: true, tooLarge: true }
const plain = content => ({ content, binary: false, exists: true })
const pointer = oid => plain(`Subproject commit ${oid}\n`)
function side(bytes, file) {
  if (!looksBinary(bytes)) return plain(bytes.toString('utf8'))
  return { content: PREVIEWS[extension(file)] ? bytes.toString('base64') : '', binary: true, exists: true }
}

/** The file as a commit has it, or as the index has it when `commit` is null. */
export async function storedSide(git, cwd, commit, file, options) {
  const args = commit === null ? ['ls-files', '--stage', '-z', '--', file] : ['ls-tree', '-z', commit, '--', file]
  const listed = await git(cwd, ['--literal-pathspecs', ...args], options)
  if (listed.code !== 0) {
    // Before the first commit there is no HEAD to have the file.
    if (commit === 'HEAD' && (await commitOf(git, cwd, 'HEAD', options)).code === 1) return absent
    throw new RpcError('git_failed', gitReason(listed))
  }
  // 'mode oid stage<TAB>path' from the index, 'mode type oid<TAB>path' from a commit.
  const found = listed.stdout.split('\0').map(line => /^(\d+) (\S+) (\S+)\t([^]*)$/.exec(line))
    .find(row => row && row[4] === file && (commit !== null || row[3] === '0'))
  if (!found || found[2] === 'tree') return absent
  const oid = commit === null ? found[2] : found[3]
  if (found[1] === '160000') return pointer(oid)
  try {
    const blob = await git(cwd, ['cat-file', 'blob', oid], { ...options, encoding: 'buffer', maxOutput: SIDE_LIMIT })
    if (blob.code !== 0) throw new RpcError('git_failed', `Git could not read ${file}.`)
    return side(blob.stdout, file)
  } catch (error) {
    if (error.code === 'git_output_too_large') return tooLarge
    throw error
  }
}

/** The file as it is on disk. A link is its target's name, as in git; it is never followed. */
async function diskSide(git, root, file, options) {
  let dir, info
  try {
    dir = await confine(root, path.dirname(file) === '.' ? '' : path.dirname(file))
    info = await lstat(path.join(dir, path.basename(file)))
  } catch (error) {
    if (error.code === 'path_not_found' || isMissing(error)) return absent
    throw error instanceof RpcError ? error : new RpcError('path_unavailable', `${file} cannot be read.`)
  }
  const real = path.join(dir, path.basename(file))
  if (info.isSymbolicLink()) return plain(await readlink(real))
  if (info.isDirectory()) {
    // Only a submodule has a commit of its own; in any other folder git would answer for the project.
    const answer = await git(real, ['rev-parse', '--show-toplevel', 'HEAD'], options)
    const [top, oid] = answer.stdout.split('\n')
    return answer.code === 0 && await realpath(top).catch(() => '') === real ? pointer(oid) : absent
  }
  if (info.size > SIDE_LIMIT) return tooLarge
  return side((await readRegular(real, SIDE_LIMIT, file)).bytes, file)
}

const lines = text => { let count = text ? 1 : 0; for (let at = text.indexOf('\n'); at >= 0; at = text.indexOf('\n', at + 1)) count += 1; return count }

export function describeDiff(left, right, file, deleted) {
  let diff
  if (left.binary || right.binary) {
    const mimeType = PREVIEWS[extension(file)]
    diff = { kind: 'binary', originalContent: left.content, modifiedContent: right.content,
      originalIsBinary: left.binary, modifiedIsBinary: right.binary, ...(mimeType ? { isImage: true, mimeType } : {}),
      ...(left.tooLarge || right.tooLarge ? { tooLarge: true } : {}), ...(deleted ? { modifiedDeleted: true } : {}) }
  } else {
    diff = { kind: 'text', originalContent: left.content, modifiedContent: right.content, originalIsBinary: false, modifiedIsBinary: false }
    const characterCount = left.content.length + right.content.length
    const lineCounts = { original: lines(left.content), modified: lines(right.content) }
    const reason = characterCount > MAX_CHARACTERS ? 'character-count'
      : Math.max(lineCounts.original, lineCounts.modified) > MAX_LINES ? 'line-count' : null
    if (reason) {
      Object.assign(diff, { originalContent: '', modifiedContent: '', largeDiffRenderLimit: { limited: true, reason, lineCounts,
        characterCount, limits: { maxLinesPerSide: MAX_LINES, maxCombinedCharacters: MAX_CHARACTERS } } })
    }
  }
  // By this code the page shows "too large" in place of an error.
  if (Buffer.byteLength(JSON.stringify(diff)) > ANSWER_LIMIT) {
    throw new RpcError('diff_too_large', 'This diff is too large to open over a remote connection.')
  }
  return diff
}

/** Staged: last commit against the index. Otherwise the index, or the last commit, against the disk. */
export async function diffFile(git, root, p, options = {}) {
  const file = relativePath(p.filePath), old = p.oldPath ? relativePath(p.oldPath) : file
  const [left, right] = await Promise.all(p.staged === true
    ? [storedSide(git, root, 'HEAD', old, options), storedSide(git, root, null, file, options)]
    : [storedSide(git, root, p.compareAgainstHead === true ? 'HEAD' : null, file, options), diskSide(git, root, file, options)])
  return describeDiff(left, right, file, !right.exists)
}

export async function diffBranchFile(git, root, p, options = {}) {
  const file = relativePath(p.filePath), old = p.oldPath ? relativePath(p.oldPath) : file
  const { mergeBase, headOid } = p.compare ?? {}
  for (const oid of [mergeBase, headOid]) {
    if (typeof oid !== 'string' || !/^([0-9a-f]{40}|[0-9a-f]{64})$/i.test(oid)) throw new RpcError('invalid_argument', 'Invalid commit')
  }
  await mustGit(git, root, ['cat-file', '-e', headOid + '^{commit}'], options)
  const [left, right] = await Promise.all([storedSide(git, root, mergeBase, old, options), storedSide(git, root, headOid, file, options)])
  return describeDiff(left, right, file, false)
}
