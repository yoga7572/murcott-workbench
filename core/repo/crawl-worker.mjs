// The thread behind crawl.mjs: one list of file names per folder, filled while it is being asked.
import { spawn } from 'node:child_process'
import { parentPort, workerData } from 'node:worker_threads'
import { listArguments } from './crawl.mjs'
import { rankFiles } from './listing.mjs'
import { isInside } from './paths.mjs'

const { tool } = workerData
// `wait`: how long a question waits for the whole list. The page gives up after fifteen seconds and a
// person long before, so what is known by then is the answer, marked as not all there is.
const { wait = 3000, quick = 1000, fresh = 60_000 } = workerData.times ?? {}
// The upper folders are listed first: that is quick, and where most of what is looked for lies.
const SHALLOW = 4
const roots = new Map(), running = new Set()
let stopping = false

function crawl(root) {
  const list = { files: [], seen: null, done: false, partial: false, began: performance.now(), took: 0 }
  const pass = depth => new Promise(resolve => {
    // The one that was ended here must not be followed by the next.
    if (stopping) return resolve()
    const child = spawn(tool, listArguments(depth), { cwd: root, stdio: ['ignore', 'pipe', 'ignore'] })
    running.add(child)
    let rest = Buffer.alloc(0)
    child.stdout.on('data', chunk => {
      const end = chunk.lastIndexOf(0)
      if (end < 0) { rest = Buffer.concat([rest, chunk]); return }
      const names = Buffer.concat([rest, chunk.subarray(0, end)]).toString('utf8').split('\0')
      rest = Buffer.from(chunk.subarray(end + 1))
      for (const name of names) {
        // The second pass comes by the upper files again.
        if (depth) list.seen.add(name)
        else if (list.seen.has(name)) continue
        list.files.push(name)
      }
    })
    child.on('error', () => { running.delete(child); list.partial = true; resolve() })
    // 0 or 1: all of it. Anything else: some folder could not be read.
    child.on('close', code => { running.delete(child); if (code !== 0 && code !== 1) list.partial = true; resolve() })
  })
  list.ready = (async () => {
    list.seen = new Set()
    await pass(SHALLOW)
    await pass(0)
    list.seen = null
    list.done = true
    list.took = performance.now() - list.began
    list.at = performance.now()
  })()
  return list
}

/** The newest list that can answer. A folder listed in a moment is listed each time; a large one is kept for a while. */
async function listOf(root) {
  let entry = roots.get(root)
  if (!entry) roots.set(root, entry = { list: crawl(root), next: null })
  else if (entry.list.done && !entry.next && (entry.list.took < quick || performance.now() - entry.list.at > fresh)) {
    const next = crawl(root)
    entry.next = next
    void next.ready.then(() => { entry.list = next; entry.next = null })
  }
  const coming = entry.next ?? (entry.list.done ? null : entry.list)
  if (coming) {
    let timer
    await Promise.race([coming.ready, new Promise(resolve => { timer = setTimeout(resolve, wait) })])
    clearTimeout(timer)
  }
  return entry.list
}

async function answer({ kind, root, query, limit, most, left, endings }) {
  const list = await listOf(root)
  let files = list.files
  if (left.length) files = files.filter(file => !left.some(folder => isInside(folder, file)))
  if (kind === 'list') {
    if (endings) files = files.filter(file => endings.some(ending => file.toLowerCase().endsWith(ending)))
    files = files.length > most ? files.slice(0, most).sort() : [...files].sort()
    return { files, partial: list.partial, incomplete: !list.done }
  }
  const found = rankFiles(files, query)
  return { files: found.slice(0, limit), total: found.length, partial: list.partial, incomplete: !list.done }
}

parentPort.on('message', async ({ id, stop, ...question }) => {
  if (stop) {
    stopping = true
    await Promise.all([...running].map(child => new Promise(resolve => { child.once('close', resolve); child.kill('SIGKILL') })))
    process.exit(0)
  }
  try { parentPort.postMessage({ id, answer: await answer(question) }) }
  catch (error) { parentPort.postMessage({ id, error: { code: error.code ?? 'listing_failed', message: String(error.message ?? error) } }) }
})
