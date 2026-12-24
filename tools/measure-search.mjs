// How long finding a file by name and searching text take in one folder, asked the way the window asks.
//
// Usage: tools/one-heavy-job.sh node tools/measure-search.mjs <folder> [--rounds 3] [--name README] [--warm-name package] [--text needle] [--name-only | --text-only]
//
// No window is opened. Each round starts the part of the host that lists and searches anew, asks once
// (cold: nothing listed yet) and once more (warm; for another name, as a given answer may be kept).
// `first` is the time to the first answer that has a file in it, `all` that to the answer that is not
// marked as still going on. The folder is only read; file names and found text are never printed, only
// counts and milliseconds.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { parseArgs } from 'node:util'
import { createClientEvents } from '../core/rpc/client-events.mjs'
import { createRpcHost } from '../core/rpc/host.mjs'
import { registerRepoRpc } from '../core/repo/rpc.mjs'

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  rounds: { type: 'string', default: '3' }, name: { type: 'string', default: 'README' },
  'warm-name': { type: 'string', default: 'package' }, text: { type: 'string', default: 'needle' },
  'name-only': { type: 'boolean' }, 'text-only': { type: 'boolean' } } })
if (positionals.length !== 1) {
  console.error('usage: node tools/measure-search.mjs <folder> [--rounds 3] [--name README] [--warm-name package] [--text needle] [--name-only | --text-only]')
  process.exit(64)
}
const folder = path.resolve(positionals[0])
// The page asks again after this long while names are still being collected (quick-open-file-list.ts).
const ASK_AGAIN = 1500
const LONGEST = 120_000
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

/** Processor time nobody uses right now, in percent; the second sample is the one that says something. */
function idle() {
  try {
    const rows = execFileSync('top', ['-l', '2', '-n', '0', '-s', '1'], { encoding: 'utf8' }).match(/([\d.]+)% idle/g)
    return Math.round(parseFloat(rows.at(-1))) + '%'
  } catch { return 'unknown' }
}

async function hosted(use) {
  const home = mkdtempSync(path.join(tmpdir(), 'mms-'))
  const host = createRpcHost({ runtimeId: 'measure' })
  const service = registerRepoRpc(host, { db: ':memory:', events: createClientEvents(), home, trash: async () => { throw new Error('nothing is deleted here') } })
  const listening = new Map()
  let count = 0
  const connection = () => host.connection({ sendText: text => { const answer = JSON.parse(text); listening.get(answer.id)?.(answer) }, sendBinary() {}, close() {} })
  /** Asks as a subscription on a connection of its own, as the page does. `onAnswer` returns true for the last one. */
  const ask = (method, params, onAnswer) => new Promise((resolve, reject) => {
    const id = String(++count), own = connection()
    const over = (settle, value) => { clearTimeout(timer); listening.delete(id); own.onClose(); settle(value) }
    const timer = setTimeout(() => over(reject, new Error(method + ' did not answer')), LONGEST)
    listening.set(id, answer => {
      if (!answer.ok) over(reject, new Error(`${method}: ${answer.error.code}`))
      else if (onAnswer(answer.result)) over(resolve, answer.result)
    })
    own.onText(JSON.stringify({ id, method, params, stream: true }))
  })
  try {
    const { repo } = await ask('repo.add', { path: folder, kind: 'folder' }, () => true).catch(() => { throw new Error('this folder could not be opened as a project') })
    return await use((method, params, onAnswer) => ask(method, { worktree: `id:${repo.id}::${repo.path}`, ...params }, onAnswer))
  } finally { await service.close(); rmSync(home, { recursive: true, force: true }) }
}

async function find(ask, query) {
  const began = performance.now()
  let first, answers = 0, found
  do {
    if (found) await pause(ASK_AGAIN)
    found = await ask('files.searchPaths', { query, limit: 32, mode: 'quick-open' }, () => true)
    answers++
    if (found.files.length) first ??= performance.now() - began
  } while (found.incomplete && performance.now() - began < LONGEST)
  return { first, all: performance.now() - began, answers, found: found.totalCount, cut: found.truncated }
}

async function search(ask, query) {
  const began = performance.now()
  let first, answers = 0
  const last = await ask('files.search', { query, maxResults: 2000, batches: true }, result => {
    answers++
    if (result.files.length) first ??= performance.now() - began
    return !result.incomplete
  })
  return { first, all: performance.now() - began, answers, found: last.totalMatches, cut: last.truncated }
}

const ms = value => value === undefined ? 'none' : Math.round(value) + ' ms'
const say = (what, round, { first, all, answers, found, cut }, free) => console.log(
  `${what}  round ${round}  first ${ms(first)}  all ${ms(all)}  answers ${answers}  matches ${found}${cut ? '+' : ''}  idle before ${free}`)

// The host's list thread does not keep a process alive by itself; the window's own server does that.
const awake = setInterval(() => {}, 1000)
for (let round = 1; round <= Number(values.rounds); round++) {
  if (!values['text-only']) await hosted(async ask => {
    let free = idle()
    // Opening the panel asks for the list before a letter is typed.
    const opened = ask('files.listAll', { maxResults: 20_001 }, () => true).catch(() => {})
    say('name cold', round, await find(ask, values.name), free)
    await opened
    free = idle()
    say('name warm', round, await find(ask, values['warm-name']), free)
  })
  if (!values['name-only']) await hosted(async ask => {
    let free = idle()
    say('text cold', round, await search(ask, values.text), free)
    free = idle()
    say('text warm', round, await search(ask, values.text), free)
  })
}
clearInterval(awake)
