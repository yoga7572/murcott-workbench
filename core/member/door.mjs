import { chmodSync, existsSync, linkSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { after as wait } from '../after.mjs'

export const validId = id => typeof id === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(id)
export const read = path => JSON.parse(readFileSync(path, 'utf8'))
const privateDir = path => { mkdirSync(path, { recursive: true, mode: 0o700 }); chmodSync(path, 0o700) }
export function replace(path, value, mode = 0o600) {
  const tmp = path + '.' + randomUUID()
  try {
    writeFileSync(tmp, value, { flag: 'wx', mode })
    renameSync(tmp, path)
  } finally { rmSync(tmp, { force: true }) }
}
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"
class Refusal extends Error {
  constructor(code, message) { super(message); this.code = code }
}
export function refuse(code, message) { throw new Refusal(code, message) }
export const reopen = 'Open the member again to use this command.'
export const unknown = id => ({ outcome: 'unknown', error: { code: 'unknown', message: `Outcome unknown. Run murcott-shell request show ${id}.`, requestId: id } })
const refused = (code, message) => ({ outcome: 'refused', error: { code, message } })
export function noAnswer({ command, params, id, retry, write, untouched }) {
  if (command === 'request.show') return { outcome: 'unknown', error: { code: 'unknown',
    message: `Murcott did not answer. Request ${params?.id} is still unknown.`, requestId: params?.id } }
  if (!write) return refused('no_answer', 'Murcott did not answer.')
  return untouched && !retry ? refused('not_written', 'Nothing was written.') : unknown(id)
}
const log = e => console.error('murcott member: ' + String(e?.message ?? e).replace(/\s+/g, ' '))

export function openDoor({ dir, caller, after = wait, clock = Date.now }) {
  dir = resolve(dir)
  for (const name of ['', 'requests', 'taken', 'answers', 'bin']) privateDir(join(dir, name))
  const secretPath = join(dir, 'secret'), tmp = secretPath + '.' + randomUUID()
  if (!existsSync(secretPath)) {
    try {
      writeFileSync(tmp, randomBytes(32), { flag: 'wx', mode: 0o600, flush: true })
      try { linkSync(tmp, secretPath) } catch (e) { if (e.code !== 'EEXIST') throw e }
    } finally { rmSync(tmp, { force: true }) }
  }
  const secret = readFileSync(secretPath)
  if (secret.length !== 32) throw Error('Damaged member secret.')
  chmodSync(secretPath, 0o600)
  const sign = join(dir, 'host'), run = { pid: process.pid, id: randomUUID() }, commands = new Map()
  const key = seat => createHmac('sha256', secret).update(seat).digest('hex')
  const envOf = seat => ({ MURCOTT_MEMBER_DOOR: dir, MURCOTT_MEMBER_KEY: key(seat) })
  const entries = folder => {
    try { return readdirSync(join(dir, folder)) }
    catch (e) { if (e.code === 'ENOENT') return []; throw e }
  }
  const files = folder => entries(folder).filter(n => n.endsWith('.json') && validId(n.slice(0, -5)))
  const path = (folder, id) => join(dir, folder, id + '.json')
  const fetch = file => { try { return read(file) } catch { return null } }
  let stopping = false, pending = Promise.resolve(), stopped, timer, swept = 0
  function sweep() {
    swept = clock()
    for (const folder of ['requests', 'taken', 'answers'])
      for (const file of entries(folder)) {
        const p = join(dir, folder, file)
        try { if (statSync(p).mtimeMs < swept - 86400000) rmSync(p) } catch (e) { if (e.code !== 'ENOENT') throw e }
      }
  }
  function who(req) {
    if (typeof req?.seat !== 'string' || typeof req.key !== 'string' || !/^[0-9a-f]{64}$/.test(req.key)) return null
    return timingSafeEqual(Buffer.from(req.key, 'hex'), Buffer.from(key(req.seat), 'hex')) ? caller(req.seat) : null
  }
  async function show(member, id) {
    if (!validId(id)) refuse('invalid_argument', 'Invalid request id.')
    for (const command of commands.values()) {
      const result = await command.find?.(member, id)
      if (result) return { id, outcome: 'written', result }
    }
    const answer = fetch(path('answers', id))
    if (answer?.member === member.id) {
      const { member: owner, read: reading, attempt, trace, ...outcome } = answer
      return { id, ...outcome }
    }
    return { id, outcome: 'unknown' }
  }
  async function take(id, refuseWaiting) {
    const incoming = path('requests', id), taken = path('taken', id), answer = path('answers', id)
    const previous = fetch(answer)
    const trace = existsSync(taken) || (existsSync(answer) && (previous?.outcome !== 'refused' || previous.trace))
    try { renameSync(incoming, taken) } catch (e) { if (e.code === 'ENOENT') return; throw e }
    let identity, response, req, reading = false
    try {
      req = statSync(taken).size <= 1048576 && fetch(taken)
      if (!req || !validId(req.attempt)) refuse('invalid_request', 'Unreadable request.')
      identity = await who(req)
      if (!identity) refuse('invalid_caller', reopen)
      const command = commands.get(req.command)
      if (!command) refuse('unknown_command', 'Unknown command.')
      reading = !command.write
      if (stopping || refuseWaiting || (!Number.isFinite(req.deadline) || req.deadline <= clock()))
        response = noAnswer({ ...req, id, write: command.write, untouched: !trace })
      else if (trace && !command.find) response = unknown(id)
      else response = { outcome: 'written', result: await command.run({ ...identity, id, params: req.params }) }
    } catch (e) {
      if (e instanceof Refusal) response = refused(e.code, e.message)
      else {
        log(e)
        response = unknown(id)
      }
    }
    replace(answer, JSON.stringify({ ...response, member: identity?.member.id, read: reading && !trace, attempt: req?.attempt, trace: !!trace }))
    rmSync(taken, { force: true })
  }
  async function round(refuseWaiting = false) {
    if (clock() - swept >= 3600000) sweep()
    for (const file of files('requests')) await take(file.slice(0, -5), refuseWaiting)
  }
  function wake() {
    if (!stopping) timer = after(250, () => {
      pending = round().catch(log)
      pending.then(wake)
    })
  }
  commands.set('request.show', { run: ({ member, params }) => show(member, params?.id) })
  return {
    envOf,
    register(name, command) { commands.set(name, command) },
    async start() {
      replace(join(dir, 'bin', 'murcott-shell'), '#!/bin/sh\nexec ' + quote(process.execPath) + ' ' +
        quote(fileURLToPath(new URL('./bin/murcott-shell.mjs', import.meta.url))) + ' "$@"\n', 0o700)
      sweep()
      await round(true)
      if (!stopping) {
        try { wake(); replace(sign, JSON.stringify(run)) }
        catch (error) { timer?.(); throw error }
      }
    },
    stop() {
      if (stopped) return stopped
      stopping = true
      try { if (fetch(sign)?.id === run.id) rmSync(sign, { force: true }) }
      catch (e) { log(e) }
      try { timer?.() } catch (e) { log(e) }
      return stopped = pending.then(() => round(true)).catch(log)
    }
  }
}
