// Searching the text of a worktree. `git grep` finds the lines, so .gitignore decides what is looked at;
// in a plain folder they are read one file after the other.
import vm from 'node:vm'
import { RpcError } from '../rpc/host.mjs'
import { ANSWER_LIMIT } from './files.mjs'
import { chosen, searchFolder } from './folder.mjs'
import { gitReason } from './git.mjs'
import { confine } from './paths.mjs'

export const SEARCH_LIMIT = 2000
// The page stops waiting after 15 seconds; what was found by then is worth more than an error.
export const SEARCH_TIMEOUT = 12_000
const LINE_SHOWN = 500, LINE_KEPT = 1024 * 1024
const invalid = message => new RpcError('invalid_argument', message)

/** `*.{ts,tsx}, docs` → the single patterns; commas inside braces and brackets belong to a pattern. */
export function splitGlobs(text) {
  const out = []
  let current = '', depth = 0, bracket = false
  for (let at = 0; at < text.length; at++) {
    const char = text[at]
    if (char === '\\') { current += char + (text[++at] ?? '\\'); continue }
    if (bracket) bracket = char !== ']'
    else if (char === '[') bracket = text.indexOf(']', at) > 0
    else if (char === '{') depth++
    else if (char === '}') depth = Math.max(0, depth - 1)
    if (char === ',' && !depth && !bracket) { out.push(current); current = '' } else current += char
  }
  return [...out, current].map(part => part.trim()).filter(Boolean)
}
/** Git's patterns know no braces: `a.{b,c}` becomes `a.b` and `a.c`. */
export function expandBraces(glob, room = { left: 200 }) {
  const open = glob.search(/(?<!\\)\{/)
  if (open < 0) return [glob]
  const parts = []
  let depth = 0, from = open + 1, close = -1
  for (let at = open; at < glob.length && close < 0; at++) {
    if (glob[at] === '\\') at++
    else if (glob[at] === '{') depth++
    else if (glob[at] === ',' && depth === 1) { parts.push(glob.slice(from, at)); from = at + 1 }
    else if (glob[at] === '}' && --depth === 0) { parts.push(glob.slice(from, at)); close = at }
  }
  if (close < 0 || parts.length < 2) return [glob]
  return parts.flatMap(part => {
    if (--room.left < 0) throw invalid('This file pattern has too many alternatives.')
    return expandBraces(glob.slice(0, open) + part + glob.slice(close + 1), room)
  })
}
/** A folder's name also stands for what is below it; a bare name is looked for at every depth. */
function patterns(glob) {
  return expandBraces(glob).flatMap(pattern => {
    const body = pattern.replace(/^(\.?\/)+/, '').replace(/\/+$/, '')
    if (!body || body.split('/').includes('..')) return []
    const placed = body !== pattern.replace(/\/+$/, '') || body.includes('/') ? body : '**/' + body
    return [...(pattern.endsWith('/') ? [] : [placed]), placed + '/**']
  })
}

// `name NUL line NUL text LF`. The name is read up to its NUL, so a line break in it does no harm.
function lineReader(onLine) {
  let rest = Buffer.alloc(0), skipping = false
  return chunk => {
    rest = rest.length ? Buffer.concat([rest, chunk]) : chunk
    let at = 0
    for (;;) {
      if (skipping) {
        const end = rest.indexOf(10, at)
        if (end < 0) { rest = Buffer.alloc(0); return true }
        skipping = false; at = end + 1
      }
      const name = rest.indexOf(0, at), number = name < 0 ? -1 : rest.indexOf(0, name + 1)
      if (number < 0) break
      let end = rest.indexOf(10, number + 1)
      if (end < 0) {
        // One endless line must not fill the memory; its beginning is enough to show.
        if (rest.length - number < LINE_KEPT) break
        end = rest.length; skipping = true
      }
      const text = rest.subarray(number + 1, Math.min(end, number + 1 + LINE_KEPT)).toString('utf8').replace(/\r$/, '')
      const more = onLine({ file: rest.subarray(at, name).toString('utf8'), line: Number(rest.subarray(name + 1, number)), text })
      at = skipping ? end : end + 1
      if (!more) return false
    }
    rest = rest.subarray(at)
    return true
  }
}

const escaped = text => text.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&')
/** What was asked for as expressions, the strictest reading first; none when it is not one. */
function* expressions({ query, regex, word, exact }) {
  const pattern = regex ? query : escaped(query)
  // An expression only the older reading accepts gets that one.
  for (const [flags, letter] of [['gu', '[\\p{L}\\p{N}_]'], ['g', '\\w']]) {
    const source = word ? `(?<!${letter})(?:${pattern})(?!${letter})` : pattern
    try { yield new RegExp(source, flags + (exact ? '' : 'i')) } catch { /* the next reading */ }
  }
}
// So long, in milliseconds, one search may keep this process busy with a slow pattern.
const LOCATE_TIME = 1000
/** Where in each line the matches are: [[start, length], …] per line, or null where only git could tell. */
function locate(lines, wanted, most, time) {
  // The pattern is the user's own and could keep this process busy for ever, so it runs against a clock.
  const code = `lines.map(text => { const found = []; pattern.lastIndex = 0; let m
    while (found.length < most && (m = pattern.exec(text))) { found.push([m.index, m[0].length]); if (!m[0].length) pattern.lastIndex++ }
    return found })`
  for (const pattern of expressions(wanted)) {
    try { return vm.runInNewContext(code, { lines, pattern, most }, { timeout: Math.ceil(time) }) } catch { return null }
  }
  return null
}

/** The lines git finds: { lines, stopped }. */
async function searchGit(git, root, p, { include, exclude, most, timeout, signal }) {
  const lines = []
  const ask = kind => git.run(root, ['-c', 'submodule.recurse=false', '-c', 'grep.column=false', 'grep', '-n', '-I', '--null', '--no-color',
    '--untracked', '--no-recurse-submodules', ...(p.caseSensitive ? [] : ['-i']), ...(p.wholeWord ? ['-w'] : []), kind,
    '-e', p.query, '--', ...(include.length ? include.map(glob => ':(glob)' + glob) : ['.']), ...exclude.map(glob => ':(exclude,glob)' + glob)],
  { signal, timeout, onData: lineReader(row => { lines.push(row); return lines.length < most }) })
  let answer = await ask(p.useRegex ? '-P' : '-F')
  // A git built without Perl expressions still has the plainer kind.
  if (p.useRegex && answer.code === 128 && /Perl-compatible/i.test(answer.stderr)) answer = await ask('-E')
  if (answer.stopped || answer.code === 0 || answer.code === 1) return { lines, stopped: answer.stopped }
  // Lines found before an unreadable file or a too costly pattern are kept.
  if (!lines.length) throw new RpcError(p.useRegex ? 'invalid_search' : 'git_failed', gitReason(answer))
  return { lines, stopped: 'failed' }
}

/** A long line is shown as the piece around its match; `column` stays the place in the real line. */
export function shownMatch(line, text, start, length) {
  const match = { line, column: start + 1, matchLength: length, lineContent: text }
  if (text.length <= LINE_SHOWN) return match
  let from = Math.max(0, Math.min(start - Math.floor((LINE_SHOWN - Math.min(length, LINE_SHOWN)) / 2), text.length - LINE_SHOWN))
  let to = from + LINE_SHOWN
  // Not through the middle of a character.
  if (/[\uDC00-\uDFFF]/.test(text[from])) from++
  if (to < text.length && /[\uDC00-\uDFFF]/.test(text[to])) to--
  const lead = from > 0 ? '…' : '', shownFrom = Math.min(Math.max(start, from), to)
  return { ...match, lineContent: lead + text.slice(from, to) + (to < text.length ? '…' : ''),
    displayColumn: shownFrom - from + lead.length + 1, displayMatchLength: Math.max(0, Math.min(start + length, to) - shownFrom) }
}

/** Why an answer is not all there is: as many as are shown, the time, or a part that could not be searched. */
const reason = stopped => stopped === 'enough' ? 'limit' : stopped === 'timeout' ? 'time' : 'part'

/** Turns found lines into the answer the page gets, some at a time: what one answer can hold, and no more. */
function gather(root, asked, most) {
  const inside = new Map(), files = new Map()
  // `{"files":[],"totalMatches":…,"truncated":true}` and the envelope around it fit in this.
  let totalMatches = 0, bytes = 1024, full = false, time = LOCATE_TIME
  return {
    /** → the files these lines are in, as far as there was room. All lines of a file come in one call. */
    async add(lines) {
      if (full) return []
      // Git does not go through links itself; this holds also when one appears while it looks.
      for (const { file } of lines) if (!inside.has(file)) inside.set(file, confine(root, file).then(() => true, () => false))
      for (const file of new Set(lines.map(row => row.file))) inside.set(file, await inside.get(file))
      const kept = lines.filter(row => inside.get(row.file)), added = []
      // The time is for all lines together. Once it is used up, later lines are shown without the place.
      const began = performance.now()
      const places = time > 0 ? locate(kept.map(row => row.text), asked, most, time) : null
      time = places ? time - (performance.now() - began) : 0
      for (const [at, { file, line, text }] of kept.entries()) {
        // What git found stays found, also where this pattern reads differently here: then the whole line.
        for (const [start, length] of places?.[at]?.length ? places[at] : [[0, text.length]]) {
          const match = shownMatch(line, text, start, length)
          let entry = files.get(file)
          const heading = entry ? 0 : Buffer.byteLength(JSON.stringify(file)) * 2 + Buffer.byteLength(JSON.stringify(root)) + 80
          bytes += heading + Buffer.byteLength(JSON.stringify(match)) + 1
          if (totalMatches >= most || bytes > ANSWER_LIMIT) { full = true; return added }
          if (!entry) {
            files.set(file, entry = { filePath: root.replace(/\/$/, '') + '/' + file, relativePath: file, matches: [], matchCount: 0 })
            added.push(entry)
          }
          entry.matches.push(match)
          entry.matchCount++
          totalMatches++
        }
      }
      return added
    },
    answer: stopped => ({ files: [...files.values()].sort((a, b) => a.relativePath < b.relativePath ? -1 : 1), totalMatches,
      truncated: full || Boolean(stopped), ...(full || stopped ? { stoppedBy: reason(full ? 'enough' : stopped) } : {}) })
  }
}

// The first files found go out at once, later ones together, so that a common word does not flood the page.
const BATCH_TIME = 200

/** `partial(answer)` gets the files found so far, each once, marked `incomplete`; the whole answer comes at the end. */
export async function searchText(git, root, p, { signal, timeout = SEARCH_TIMEOUT, plain = false, crawler, partial } = {}) {
  const { query, useRegex = false, wholeWord = false, caseSensitive = false } = p
  if (typeof query !== 'string' || !query || query.includes('\0') || query.length > 4096) throw invalid('Invalid search text')
  for (const key of ['includePattern', 'excludePattern']) if (p[key] != null && typeof p[key] !== 'string') throw invalid('Invalid ' + key)
  if (p.maxResults !== undefined && !(Number.isSafeInteger(p.maxResults) && p.maxResults > 0)) throw invalid('Invalid maxResults')
  const most = Math.min(p.maxResults ?? SEARCH_LIMIT, SEARCH_LIMIT), nothing = { files: [], totalMatches: 0, truncated: false }
  await confine(root, '')
  // Lines are searched one by one, so text with a line break in it is in none of them.
  if (/[\r\n]/.test(query)) return nothing

  const included = splitGlobs(p.includePattern ?? ''), excluded = splitGlobs(p.excludePattern ?? '')
  const wanted = included.filter(glob => !glob.startsWith('!'))
  const include = wanted.flatMap(patterns)
  // A pattern that can name nothing here finds nothing; it does not fall back to everything.
  if (wanted.length && !include.length) return nothing
  const exclude = [...included.filter(glob => glob.startsWith('!')), ...excluded]
    .flatMap(glob => patterns(glob.replace(/^!/, '')))

  const asked = { query, regex: useRegex, word: wholeWord, exact: caseSensitive }, limits = { include, exclude, most, timeout, signal }
  const gathered = gather(root, asked, most)
  let found
  if (crawler) {
    const kept = new Map()
    const keeps = file => { if (!kept.has(file)) kept.set(file, chosen([file], include, []).length > 0); return kept.get(file) }
    let waiting = [], timer = null, work = Promise.resolve(), sent = false
    const flush = () => {
      clearTimeout(timer); timer = null
      const lines = waiting
      waiting = []
      work = work.then(async () => {
        const files = await gathered.add(lines)
        if (!partial || !files.length || signal?.aborted) return
        sent = true
        partial({ files, totalMatches: files.reduce((sum, file) => sum + file.matchCount, 0), truncated: false, incomplete: true })
      })
      // Its error is met where the work is waited for.
      work.catch(() => {})
    }
    const collect = rows => { waiting = waiting.concat(rows); timer ??= setTimeout(flush, sent ? BATCH_TIME : 0) }
    try { found = await crawler.search(root, p, { exclude, keeps, found: collect, most, timeout, signal }) }
    finally { clearTimeout(timer) }
    // What came last goes into the whole answer only.
    partial = undefined
    flush()
    await work
    return gathered.answer(found.stopped)
  }
  if (plain) {
    const [pattern] = expressions(asked)
    if (!pattern) throw new RpcError('invalid_search', 'This is not a valid regular expression.')
    // Without `g`: whether a line has it, not where.
    found = await searchFolder(root, { ...limits, pattern: new RegExp(pattern.source, pattern.flags.replace('g', '')) })
  } else found = await searchGit(git, root, p, limits)
  await gathered.add(found.lines)
  return gathered.answer(found.stopped)
}
