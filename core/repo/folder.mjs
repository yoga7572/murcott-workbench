// A workspace that is a plain folder, not a git repository: the home of a bot or of a room. Its files
// are found by walking it, within limits, because there is no git to ask.
import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import vm from 'node:vm'
import { RpcError } from '../rpc/host.mjs'
import { looksBinary, readRegular } from './files.mjs'
import { confine } from './paths.mjs'

export const FOLDER_FILES = 50_000
export const FOLDER_TIME = 8_000
const SEARCHED_SIZE = 5 * 1024 * 1024
// What tools put there for themselves (desktop/src/shared/quick-open/quick-open-filter.ts). Editor
// settings such as .vscode stay visible: people write those.
export const SKIPPED = new Set(['.git', '.jj', '.hg', '.svn', 'node_modules', '.next', '.nuxt', '.cache', '.yarn', '.pnpm-store',
  '.terraform', '.npm', '.npm-global', '.gvfs', '__pycache__', '.venv'])

const FOLDER = /^(?:id:)?folder:([^]+)$/
/** The folder's own id in a selector such as `id:folder:<id>`, or null for any other workspace. */
export const folderId = selector => typeof selector === 'string' ? FOLDER.exec(selector)?.[1] ?? null : null
export const notRepository = () =>
  new RpcError('not_a_git_repository', 'This workspace is a plain folder, not a git repository.')

/**
 * Whether `root` holds a repository of its own. One further up does not count (`git` must be bound to
 * `root`), nor does a `.git` file or link: those name a repository somewhere else.
 */
export async function isCheckout(git, root, { signal } = {}) {
  if (!(await lstat(path.join(root, '.git')).catch(() => null))?.isDirectory()) return false
  // The limit on how far git looks is a list with ':' between its entries; such a name cannot be in it.
  const real = await realpath(root)
  if (real.includes(':')) return false
  const answer = await git(root, ['rev-parse', '--path-format=absolute', '--show-toplevel'], { signal })
  return answer.code === 0 && await realpath(answer.stdout.replace(/\n$/, '')).catch(() => null) === real
}

/** Whether `root`, no checkout of its own, still belongs to a repository: a folder further down in one,
 *  or a linked worktree. `git` must not be bound to `root`. Only to say so; nothing is read from there. */
export async function belongsToRepository(git, root, { signal } = {}) {
  const answer = await git(root, ['rev-parse', '--is-inside-work-tree'], { signal }).catch(() => null)
  return answer?.code === 0 && answer.stdout.trim() === 'true'
}

/** → { files, stopped, unreadable }: `stopped` when a limit was reached first. Links are not followed.
 *  `from` are the folders to start in, the whole of `root` unless given; what `skip(path)` is true for stays out. */
export async function walkFolder(root, { signal, files: most = FOLDER_FILES, time = FOLDER_TIME, from = [''], skip = () => false } = {}) {
  const until = performance.now() + time, files = [], waiting = from.filter(folder => !SKIPPED.has(path.basename(folder)))
  let unreadable = false
  await confine(root, '')
  // Upper folders first, so that a limit costs the deepest files.
  for (let at = 0; at < waiting.length; at++) {
    if (signal?.aborted) throw new RpcError('cancelled', 'Cancelled')
    if (performance.now() >= until) return { files, stopped: true, unreadable }
    let found
    try { found = await readdir(await confine(root, waiting[at]), { withFileTypes: true }) }
    catch { unreadable = true; continue }
    for (const entry of found) {
      const file = waiting[at] ? waiting[at] + '/' + entry.name : entry.name
      if (skip(file)) continue
      if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) waiting.push(file) }
      // `.git` can be a file too, one that names a repository elsewhere.
      else if (entry.isFile() && entry.name !== '.git') {
        if (files.length >= most) return { files, stopped: true, unreadable }
        files.push(file)
      }
    }
  }
  return { files, stopped: false, unreadable }
}

/** A git path pattern as an expression: `*` stays within one folder, `**` does not. */
export function globExpression(glob) {
  let out = ''
  for (let at = 0; at < glob.length; at++) {
    const char = glob[at]
    if (char === '*') {
      let end = at
      while (glob[end] === '*') end++
      const wide = end - at === 2 && (at === 0 || glob[at - 1] === '/') && (end === glob.length || glob[end] === '/')
      if (!wide) { out += '[^/]*'; at = end - 1 }
      else if (end === glob.length) { out += '.+'; at = end } else { out += '(?:.*/)?'; at = end }
    } else if (char === '?') out += '[^/]'
    else if (char === '[' && glob.indexOf(']', at + 2) > 0) {
      const end = glob.indexOf(']', at + 2), body = glob.slice(at + 1, end)
      out += '[' + body.replace(/^!/, '^').replace(/[\\[]/g, '\\$&') + ']'
      at = end
    } else out += (char === '\\' && at + 1 < glob.length ? glob[++at] : char).replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
  }
  return '^' + out + '$'
}

/** Runs one of the user's own patterns over texts, against a clock: true or false for each. */
function tester(patterns) {
  const context = vm.createContext({ patterns, texts: [] })
  const script = new vm.Script('texts.map(text => patterns.some(pattern => pattern.test(text)))')
  return (texts, timeout) => { context.texts = texts; return script.runInContext(context, { timeout: Math.max(1, Math.ceil(timeout)) }) }
}
export function chosen(files, include, exclude) {
  if (!include.length && !exclude.length) return files
  const expressions = globs => {
    try { return globs.map(glob => new RegExp(globExpression(glob), 's')) }
    catch { throw new RpcError('invalid_argument', 'Invalid file pattern') }
  }
  try {
    const wanted = include.length && tester(expressions(include))(files, 1000)
    const left = exclude.length && tester(expressions(exclude))(files, 1000)
    return files.filter((_, at) => (!wanted || wanted[at]) && !(left && left[at]))
  } catch (error) {
    if (error instanceof RpcError) throw error
    throw new RpcError('invalid_argument', 'This file pattern takes too long to match.')
  }
}

/** The lines of the folder's text files that `pattern` is in: { lines, stopped }. */
export async function searchFolder(root, { pattern, include, exclude, most, timeout, signal }) {
  const until = performance.now() + timeout
  const walked = await walkFolder(root, { signal, time: Math.min(FOLDER_TIME, timeout) })
  const test = tester([pattern]), lines = []
  let stopped = walked.stopped || walked.unreadable
  for (const file of chosen(walked.files, include, exclude).sort()) {
    if (signal?.aborted) throw new RpcError('cancelled', 'Cancelled')
    if (performance.now() >= until) { stopped = 'timeout'; break }
    let read
    try { read = await readRegular(await confine(root, file), SEARCHED_SIZE + 1, file) }
    // Gone since it was listed, or not ours to read.
    catch { stopped = true; continue }
    if (looksBinary(read.bytes)) continue
    if (read.size > SEARCHED_SIZE) { stopped = true; continue }
    const texts = read.bytes.toString('utf8').split('\n').map(text => text.replace(/\r$/, ''))
    // What follows the last line break is no line.
    if (texts.at(-1) === '') texts.pop()
    let hits
    try { hits = test(texts, Math.min(1000, until - performance.now())) }
    catch { stopped = true; break }
    for (const [at, hit] of hits.entries()) {
      if (!hit) continue
      lines.push({ file, line: at + 1, text: texts[at] })
      if (lines.length >= most) return { lines, stopped: 'enough' }
    }
  }
  return { lines, stopped }
}
