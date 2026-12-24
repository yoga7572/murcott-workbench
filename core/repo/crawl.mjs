// Finding files and text in a folder that may hold a million files and has no git to ask. The search
// tool that comes with the app does the walking and reads the ignore rules of every repository inside.
// The list of names is kept, ranked and cut in a thread of its own, so the page's other requests go on.
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { RpcError } from '../rpc/host.mjs'
import { SKIPPED } from './folder.mjs'

const BUNDLED = `../../desktop/node_modules/@vscode/ripgrep-universal/bin/${process.platform}-${process.arch}/rg`
export function findSearchTool(env = process.env) {
  const candidates = [env.MURCOTT_RG, fileURLToPath(new URL(BUNDLED, import.meta.url))]
  return candidates.find(file => file && existsSync(file)) ?? null
}

// The last pattern that names a file decides, so what tools keep for themselves goes last.
const skipped = [...SKIPPED].flatMap(name => ['-g', '!**/' + name])
// `--no-ignore-parent`: a rule written for some folder further up is not about this one.
const COMMON = ['--no-config', '--hidden', '--no-ignore-parent', '--color', 'never']
export const listArguments = depth => [...COMMON, '--files', '--null', ...(depth ? ['--max-depth', String(depth)] : []), ...skipped]
const searchArguments = (p, exclude) => [...COMMON, '--json', p.useRegex ? '--engine=auto' : '--fixed-strings',
  p.caseSensitive ? '--case-sensitive' : '--ignore-case', ...(p.wholeWord ? ['--word-regexp'] : []),
  ...exclude.flatMap(glob => ['-g', '!' + glob]), ...skipped, '--regexp', p.query, './']

const RECORD = 32 * 1024 * 1024
const cancelled = () => new RpcError('cancelled', 'Cancelled')

/** `close()` ends the thread and every search still at work, and settles once they are gone. */
export function createCrawler({ tool = findSearchTool(), idle = 5 * 60_000, times = {} } = {}) {
  if (!tool) return null
  const searching = new Set(), asked = new Map()
  let worker = null, count = 0, closed = false, rest

  function start() {
    const own = new Worker(new URL('./crawl-worker.mjs', import.meta.url), { workerData: { tool, times }, env: process.env })
    const lost = () => {
      if (worker === own) worker = null
      for (const [id, { reject, by }] of asked) if (by === own) { asked.delete(id); reject(new RpcError('listing_failed', 'Listing the files of this folder stopped unexpectedly.')) }
    }
    own.on('message', ({ id, error, answer }) => {
      const waiting = asked.get(id)
      if (!waiting) return
      asked.delete(id)
      if (error) waiting.reject(new RpcError(error.code, error.message))
      else waiting.resolve(answer)
    })
    own.on('error', lost)
    own.on('exit', lost)
    own.unref()
    return own
  }
  function ask(question, signal) {
    if (closed) return Promise.reject(new RpcError('cancelled', 'Murcott is closing.'))
    if (signal?.aborted) return Promise.reject(cancelled())
    worker ??= start()
    clearTimeout(rest)
    // A list of a million names is not kept for a folder nobody looks at.
    rest = setTimeout(() => { if (!asked.size) { const own = worker; worker = null; own?.postMessage({ stop: true }) } }, idle)
    rest.unref()
    const id = ++count, by = worker
    return new Promise((resolve, reject) => {
      // Nobody waits for it any more: the thread turns to the next question.
      const give = () => { if (asked.delete(id)) { by.postMessage({ giveUp: id }); reject(cancelled()) } }
      signal?.addEventListener('abort', give, { once: true })
      const done = settle => value => { signal?.removeEventListener('abort', give); settle(value) }
      asked.set(id, { by, resolve: done(resolve), reject: done(reject) })
      by.postMessage({ id, ...question })
    })
  }

  /**
   * Gives the lines that match to `found`, one file's at a time and as they are found → { stopped }.
   * `keeps(file)` says which files count.
   */
  function search(root, p, { exclude, keeps, found, most, timeout, signal }) {
    if (closed) return Promise.reject(new RpcError('cancelled', 'Murcott is closing.'))
    if (signal?.aborted) return Promise.reject(cancelled())
    return new Promise((resolve, reject) => {
      const child = spawn(tool, searchArguments(p, exclude), { cwd: root, stdio: ['ignore', 'pipe', 'pipe'] })
      const perFile = new Map()
      let lines = 0, stopped, waiting = [], size = 0, errors = '', over = false
      const stop = why => { if (!stopped) { stopped = why; child.kill('SIGTERM') } }
      const abort = () => stop('cancelled'), timer = setTimeout(() => stop('timeout'), timeout)
      signal?.addEventListener('abort', abort, { once: true })
      let leave
      const entry = { stop: abort, gone: new Promise(done => { leave = done }) }
      searching.add(entry)
      const give = rows => { if (rows?.length) { lines += rows.length; found(rows) } }
      function record(text) {
        const { type, data } = JSON.parse(text), file = data.path?.text?.replace(/^\.\//, '')
        if (file === undefined || !keeps(file)) return
        if (type === 'match' && data.lines.text !== undefined) {
          if (!perFile.has(file)) perFile.set(file, [])
          perFile.get(file).push({ file, line: data.line_number, text: data.lines.text.replace(/\r?\n$/, '') })
        } else if (type === 'end') {
          // A zero byte further down: not a text file after all.
          if (data.binary_offset === null) give(perFile.get(file))
          perFile.delete(file)
          if (lines >= most) stop('enough')
        }
      }
      child.stdout.on('data', chunk => {
        if (stopped) return
        let from = 0
        for (let end; (end = chunk.indexOf(10, from)) >= 0; from = end + 1) {
          waiting.push(chunk.subarray(from, end))
          try { record(Buffer.concat(waiting).toString('utf8')) } catch { stop('failed') }
          waiting = []; size = 0
          if (stopped) return
        }
        waiting.push(chunk.subarray(from)); size += chunk.length - from
        if (size > RECORD) stop('failed')
      })
      child.stderr.on('data', chunk => { if (errors.length < 4000) errors += chunk })
      const finish = settle => value => {
        if (over) return
        over = true
        clearTimeout(timer); signal?.removeEventListener('abort', abort)
        searching.delete(entry); leave(); settle(value)
      }
      child.on('error', finish(() => reject(new RpcError('search_unavailable', 'The search tool could not be started.'))))
      child.on('close', finish(code => {
        if (stopped === 'cancelled') return reject(cancelled())
        // Of the files cut off halfway, what was found is kept.
        for (const rows of perFile.values()) give(rows)
        // 0 found, 1 nothing, 2 something could not be read or the expression is not one.
        if (!stopped && code !== 0 && code !== 1) {
          if (!lines && /regex|parse error|PCRE2/i.test(errors)) return reject(new RpcError('invalid_search', 'This is not a valid regular expression.'))
          stopped = 'failed'
        }
        resolve({ stopped })
      }))
    })
  }

  return {
    search,
    /** The best matches for a name → { files, total, partial, incomplete }. */
    find: (root, query, { limit, left = [], signal }) => ask({ kind: 'find', root, query, limit, left }, signal),
    /** The first `most` files (of these endings) in order → the same. */
    list: (root, { most, left = [], endings, signal }) => ask({ kind: 'list', root, most, left, endings }, signal),
    async close() {
      closed = true
      clearTimeout(rest)
      const own = worker
      worker = null
      if (own) {
        // It ends its own child before it goes.
        const gone = new Promise(resolve => own.once('exit', resolve))
        own.postMessage({ stop: true })
        await gone
      }
      await Promise.all([...searching].map(({ stop, gone }) => { stop(); return gone }))
    }
  }
}
