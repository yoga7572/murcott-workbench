// The files of a worktree by name: for opening one quickly and for links between Markdown files.
// Git makes the list; what .gitignore leaves out is in it only where it is asked for, and without what
// tools put there for themselves (node_modules and the like). A plain folder is walked.
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { ANSWER_LIMIT, extension, isBinaryName } from './files.mjs'
import { walkFolder } from './folder.mjs'
import { gitReason, mustGit } from './git.mjs'
import { confine, isInside, relativePath } from './paths.mjs'
import { parseStatus } from './status.mjs'

export const LIST_LIMIT = 5000
export const LIST_ALL_LIMIT = 20_001
// Asked for with every letter typed, so looking through ignored folders must not take long.
const IGNORED_TIME = 1500
const MARKDOWN = new Set(['.md', '.mdx', '.markdown'])
const invalid = message => new RpcError('invalid_argument', message)
const names = text => text.split('\0').filter(Boolean)
const strings = (value, what, most) => {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > most || value.some(row => typeof row !== 'string')) throw invalid('Invalid ' + what)
  return value
}

// The page names folders to leave out, mostly other worktrees inside this one, by their full path.
const leftOut = (root, excludePaths) => strings(excludePaths, 'excludePaths', 10_000).map(file => path.relative(root, path.resolve(root, file)))
  .filter(file => file && isInside(root, path.join(root, file)))

/**
 * → { files, stopped, partial }: tracked files that are there and untracked ones that are not ignored,
 * in order. Only a plain folder can be `stopped` by a limit, or `partial` where it could not be read.
 * With `includeIgnored` also { ignored, ignoredPartial }: the ignored files, as far as the limits go.
 */
export async function listFiles(git, root, { signal, excludePaths, includeIgnored = false, plain = false, folder } = {}) {
  await confine(root, '')
  const left = leftOut(root, excludePaths)
  const finish = files => files.filter(file => !left.some(folder => isInside(folder, file))).sort((a, b) => a < b ? -1 : 1)
  if (plain) {
    const { files, stopped, unreadable } = await walkFolder(root, { signal, ...folder })
    return { files: finish(files), stopped, partial: stopped || unreadable }
  }
  const [tracked, untracked, deleted] = await Promise.all([['-s'], ['--others', '--exclude-standard'], ['--deleted']]
    .map(args => mustGit(git, root, ['ls-files', '-z', ...args, '--', '.'], { signal })))
  const missing = new Set(names(deleted)), found = new Set()
  for (const row of names(tracked)) {
    // `mode id stage TAB path`; a submodule (160000) or a link (120000) is not a file to open.
    const file = row.slice(row.indexOf('\t') + 1)
    if (row.startsWith('100') && !missing.has(file)) found.add(file)
  }
  // Another repository inside this one is listed as a folder.
  for (const file of names(untracked)) if (!file.endsWith('/')) found.add(file)
  const more = includeIgnored ? await listIgnored(git, root, { signal, skip: file => left.some(folder => isInside(folder, file)), ...folder }) : null
  return { files: finish([...found]), stopped: false, partial: false, ...(more ? { ignored: finish(more.files), ignoredPartial: more.partial } : {}) }
}

/** Git names an ignored folder as a whole; what is in it is found by walking it. */
async function listIgnored(git, root, { signal, skip, ...limits }) {
  const answer = await git(root, ['status', '--porcelain=v2', '-z', '--untracked-files=all', '--ignored=matching', '--no-renames',
    '--ignore-submodules=all', '--', '.'], { signal })
  if (answer.code !== 0) throw new RpcError('git_failed', gitReason(answer))
  const { ignoredPaths } = parseStatus(answer.stdout), folders = []
  const files = []
  for (const name of ignoredPaths) {
    const file = name.replace(/\/$/, '')
    if (skip(file)) continue
    if (name.endsWith('/')) folders.push(file)
    else if (await lstat(path.join(root, file)).then(info => info.isFile(), () => false)) files.push(file)
  }
  const walked = await walkFolder(root, { time: IGNORED_TIME, ...limits, signal, skip, from: folders })
  return { files: [...files, ...walked.files], partial: walked.stopped || walked.unreadable }
}

const entry = file => ({ relativePath: file, basename: path.posix.basename(file), kind: isBinaryName(file) ? 'binary' : 'text' })

export async function listPage(git, root, options) {
  if (options.crawler) {
    await confine(root, '')
    const { files, partial, incomplete } = await options.crawler.list(root, { most: LIST_LIMIT + 1, signal: options.signal })
    return { files: files.slice(0, LIST_LIMIT).map(entry), totalCount: files.length, truncated: partial || incomplete || files.length > LIST_LIMIT }
  }
  const { files, partial } = await listFiles(git, root, options)
  return { files: files.slice(0, LIST_LIMIT).map(entry), totalCount: files.length, truncated: partial || files.length > LIST_LIMIT }
}

/** Only paths: a full page is how the page knows that there are more. */
export async function listAll(git, root, p, options) {
  if (p.maxResults !== undefined && !(Number.isSafeInteger(p.maxResults) && p.maxResults > 0)) throw invalid('Invalid maxResults')
  const candidates = p.candidatePaths === undefined ? null : new Set(strings(p.candidatePaths, 'candidatePaths', 100))
  const most = Math.min(p.maxResults ?? LIST_ALL_LIMIT, LIST_ALL_LIMIT)
  let files, stopped, ignored = []
  if (options.crawler) {
    const left = leftOut(root, p.excludePaths)
    await confine(root, '')
    // Whether a few named files are still there needs no list of a million others.
    if (candidates) return (await Promise.all([...candidates].map(async file => {
      const there = !left.some(folder => isInside(folder, file)) &&
        await (async () => lstat(await confine(root, relativePath(file))))().catch(() => null)
      return there?.isFile() ? [file] : []
    }))).flat().sort().slice(0, most)
    const found = await options.crawler.list(root, { most, left, signal: options.signal })
    files = found.files; stopped = found.incomplete || found.partial
  } else ({ files, stopped, ignored = [] } = await listFiles(git, root, { ...options, excludePaths: p.excludePaths, includeIgnored: p.includeIgnored === true }))
  const tooMany = () => new RpcError('listing_too_large', 'This workspace has too many files to list. Search for a file by name instead.')
  if (stopped && files.length < most) throw tooMany()
  // Files opened lately: which of them are still there.
  if (candidates) [files, ignored] = [files, ignored].map(list => list.filter(file => candidates.has(file)))
  files = files.slice(0, most)
  // A shorter list would pass for the whole one, so too much is said instead of cut.
  let size = Buffer.byteLength(JSON.stringify(files))
  if (size > ANSWER_LIMIT) throw tooMany()
  // The ignored ones get the room that is left: they must not cost the project's own files their place.
  for (const file of ignored) {
    size += Buffer.byteLength(JSON.stringify(file)) + 1
    if (files.length >= most || size > ANSWER_LIMIT) break
    files.push(file)
  }
  return files
}

export async function listMarkdown(git, root, options) {
  const found = options.crawler ? await confine(root, '').then(() => options.crawler.list(root, { most: LIST_ALL_LIMIT, endings: [...MARKDOWN], signal: options.signal })) : null
  const { files: all, stopped } = found ? { files: found.files, stopped: found.incomplete || found.files.length >= LIST_ALL_LIMIT }
    : await listFiles(git, root, options), files = all.filter(file => MARKDOWN.has(extension(file)))
  const documents = files.map(file => {
    const basename = path.posix.basename(file)
    return { filePath: root.replace(/\/$/, '') + '/' + file, relativePath: file, basename, name: basename.slice(0, -extension(file).length) }
  })
  if (stopped || Buffer.byteLength(JSON.stringify(documents)) > ANSWER_LIMIT) {
    throw new RpcError('markdown_document_listing_capacity', 'Workspace is too large for Markdown link completion.')
  }
  return documents
}

const fold = text => text.toLowerCase().normalize('NFC')
/** Lower is better, null is no match: the letters of `term` in order, best close together and in the file's own name. */
function score(term, file, name) {
  let total = 0, last = -1
  for (const char of term) {
    const at = file.indexOf(char, last + 1)
    if (at < 0) return null
    if (last >= 0) total += at - last - 1
    if ('/.-_ '.includes(file[at - 1] ?? '/')) total -= 5
    last = at + char.length - 1
  }
  if (!name.includes(term)) return total
  // `env` is the exact name of `.env`, and `index` that of `index.ts`.
  const bare = name.startsWith('.') && !term.startsWith('.') ? name.slice(1) : name
  const exact = bare === term || bare.slice(0, bare.lastIndexOf('.')) === term
  return total - 100 - (exact ? 100 : bare.startsWith(term) ? 50 : 0)
}
/** How well a file fits what was typed: a function of its path, lower is better, null is no match. None when nothing was typed. */
export function scorer(query) {
  const terms = [...new Set(fold(query.trim()).split(/\s+/).map(term => term.replace(/^(\.\/)+(?=.)/, '')))].filter(Boolean)
  if (!terms.length) return null
  return file => {
    const whole = fold(file), name = whole.slice(whole.lastIndexOf('/') + 1)
    let total = 0
    for (const term of terms) {
      const part = score(term, whole, name)
      if (part === null) return null
      total += part
    }
    return total
  }
}
/** The order of { file, total }: the best first. */
export const byFit = (a, b) => a.total - b.total || a.file.length - b.file.length || (a.file < b.file ? -1 : 1)
/** `later` are files that come after equally good ones of the others. */
export function rankFiles(files, query, later = []) {
  const fits = scorer(query), ranked = []
  if (!fits) return ranked
  for (const [file, handicap] of [...files.map(file => [file, 0]), ...later.map(file => [file, 25])]) {
    const total = fits(file)
    if (total !== null) ranked.push({ file, total: total + handicap })
  }
  return ranked.sort(byFit).map(row => row.file)
}

export async function findFiles(git, root, p, options) {
  const { query = '', limit = 16 } = p
  if (typeof query !== 'string' || query.length > 256) throw invalid('Invalid query')
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32) throw invalid('Invalid limit')
  if (options.crawler && query.trim()) {
    const left = leftOut(root, p.excludePaths)
    await confine(root, '')
    const found = await options.crawler.find(root, query, { limit, left, signal: options.signal })
    // `incomplete`: names are still being collected; the page says so and asks again.
    return { files: found.files.map(entry), totalCount: found.total, truncated: found.partial || found.incomplete || found.total > limit,
      ...(found.incomplete ? { incomplete: true } : {}), quickOpenSearchVersion: 3 }
  }
  // Asked with an empty query the page only wants to know whether this host can search at all.
  const { files, partial, ignored, ignoredPartial = false } = query.trim()
    ? await listFiles(git, root, { ...options, excludePaths: p.excludePaths, includeIgnored: p.includeIgnored === true }) : { files: [], partial: false }
  const found = rankFiles(files, query, ignored)
  return { files: found.slice(0, limit).map(entry), totalCount: found.length, truncated: partial || ignoredPartial || found.length > limit, quickOpenSearchVersion: 3 }
}
