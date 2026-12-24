// The thread behind crawl.mjs: one list of file names per folder, filled while it is being asked. What
// is known so far answers a question early; the page is told that more is coming and asks again.
import { spawn } from 'node:child_process'
import { parentPort, workerData } from 'node:worker_threads'
import { listArguments } from './crawl.mjs'
import { byFit, scorer } from './listing.mjs'
import { isInside } from './paths.mjs'

const { tool } = workerData
// `wait`: how long a question waits for the whole list. The page gives up after fifteen seconds and a
// person long before, so what is known by then is the answer, marked as not all there is.
// `soon`: how long someone typing a name waits when there is something to show already.
const { soon = 700, wait = 3000, quick = 1000, fresh = 60_000 } = workerData.times ?? {}
// The upper folders are listed first: that is quick, and where most of what is looked for lies.
const SHALLOW = 4
// So many names are looked at before the thread turns to what else has come in: a name typed since, more names.
const SLICE = 20_000
const roots = new Map(), running = new Set(), working = new Set()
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

/** The folder's list, and `next`, the newer one being made. A folder listed in a moment is listed each time; a large one is kept for a while. */
function entryOf(root) {
  let entry = roots.get(root)
  if (!entry) roots.set(root, entry = { list: crawl(root), next: null })
  else if (entry.list.done && !entry.next && (entry.list.took < quick || performance.now() - entry.list.at > fresh)) {
    const next = crawl(root)
    entry.next = next
    void next.ready.then(() => { entry.list = next; entry.next = null })
  }
  return entry
}
async function within(time, ready) {
  let timer
  await Promise.race([ready, new Promise(resolve => { timer = setTimeout(resolve, time) })])
  clearTimeout(timer)
}

async function listed({ root, most, left, endings }) {
  const entry = entryOf(root), coming = entry.next ?? (entry.list.done ? null : entry.list)
  if (coming) await within(wait, coming.ready)
  const { list } = entry
  let { files } = list
  if (left.length) files = files.filter(file => !left.some(folder => isInside(folder, file)))
  if (endings) files = files.filter(file => endings.some(ending => file.toLowerCase().endsWith(ending)))
  files = files.length > most ? files.slice(0, most).sort() : [...files].sort()
  return { files, partial: list.partial, incomplete: !list.done }
}

/**
 * The best `limit` names of `list` for a query, found a slice at a time as the list grows. `older` is
 * what an older list gave: it stands until this one is looked through, or a file that is on screen would
 * make room for a lesser one and come back a moment later.
 */
function ranking(list, query, limit, left, older) {
  const fits = scorer(query)
  let at = 0, total = 0, best = []
  const cut = () => { best = best.sort(byFit).slice(0, limit) }
  const behind = () => fits !== null && at < list.files.length
  const standing = () => older?.total && behind() ? older : null
  return {
    list,
    get behind() { return behind() },
    get total() { return standing()?.total ?? total },
    step() {
      for (const end = Math.min(list.files.length, at + SLICE); at < end; at++) {
        const file = list.files[at], fit = fits(file)
        if (fit === null || left.some(folder => isInside(folder, file))) continue
        total++
        best.push({ file, total: fit })
      }
      if (best.length > limit) cut()
    },
    get answer() {
      if (standing()) return older
      cut()
      return { files: best.map(row => row.file), total, partial: list.partial }
    }
  }
}

async function found({ id, root, query, limit, left }) {
  const began = performance.now(), waited = () => performance.now() - began
  const entry = entryOf(root), key = JSON.stringify([query, limit, left])
  // Asked again for the same name it goes on where it stopped.
  let own = entry.key === key ? entry.ranking : null
  for (;;) {
    const { list } = entry
    if (own?.list !== list) { own = entry.ranking = ranking(list, query, limit, left, own?.answer); entry.key = key }
    while (own.behind && !(own.total && waited() > soon)) {
      own.step()
      await new Promise(resolve => setImmediate(resolve))
      if (!working.has(id)) return null
    }
    // A newer list can have taken the place of this one while its names were looked at.
    const whole = list === entry.list && list.done && !entry.next && !own.behind
    if (whole || own.total && waited() > soon || waited() > wait) {
      return { ...own.answer, incomplete: !whole }
    }
    if (!own.behind) await within(100, (entry.next ?? list).ready)
    if (!working.has(id)) return null
  }
}

parentPort.on('message', async ({ id, stop, giveUp, ...question }) => {
  if (stop) {
    stopping = true
    await Promise.all([...running].map(child => new Promise(resolve => { child.once('close', resolve); child.kill('SIGKILL') })))
    process.exit(0)
  }
  if (giveUp) return void working.delete(giveUp)
  working.add(id)
  try { parentPort.postMessage({ id, answer: await (question.kind === 'list' ? listed(question) : found({ id, ...question })) }) }
  catch (error) { parentPort.postMessage({ id, error: { code: error.code ?? 'listing_failed', message: String(error.message ?? error) } }) }
  finally { working.delete(id) }
})
