import { randomUUID } from 'node:crypto'
import { rmSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { read, replace, reopen, validId, noAnswer } from './door.mjs'
import { itemCommand, itemText } from '../items/shell.mjs'

const fetch = path => { try { return read(path) } catch { return null } }
const alive = sign => {
  try { if (!Number.isSafeInteger(sign?.pid) || sign.pid <= 1) return false; process.kill(sign.pid, 0); return true } catch { return false }
}
const refusal = (code, message) => ({ outcome: 'refused', error: { code, message } })
export async function send({ command, params, id = randomUUID(), retry = false, write = true }, { env = process.env, timeout = 10000, interval = 50 } = {}) {
  const unanswered = untouched => noAnswer({ command, params, id, retry, write, untouched })
  const dir = env.MURCOTT_MEMBER_DOOR
  if (!dir || !env.MURCOTT_MEMBER_KEY || !env.MURCOTT_SEAT) return refusal('invalid_caller', reopen)
  if (!validId(id)) return refusal('invalid_argument', 'Invalid request id.')
  const sign = join(dir, 'host'), run = fetch(sign)
  if (!alive(run)) return refusal('not_running', 'Murcott is not running.')
  const request = join(dir, 'requests', id + '.json'), answer = join(dir, 'answers', id + '.json'), attempt = randomUUID()
  const body = JSON.stringify({ attempt, command, params, retry, seat: env.MURCOTT_SEAT, key: env.MURCOTT_MEMBER_KEY, deadline: Date.now() + timeout })
  if (Buffer.byteLength(body) > 1048576) return refusal('invalid_request', 'Request is larger than 1 MiB.')
  replace(request, body)
  const same = () => { const current = fetch(sign); return current?.id === run.id && alive(current) }
  const receive = () => {
    const result = fetch(answer)
    if (result?.attempt !== attempt) return null
    if (result.read) rmSync(answer, { force: true })
    return result
  }
  let end = performance.now() + timeout
  while (same() && performance.now() < end) {
    const result = receive()
    if (result) return result
    await sleep(interval)
  }
  try {
    if (fetch(request)?.attempt === attempt) {
      rmSync(request)
      return unanswered(true)
    }
  } catch (e) { if (e.code !== 'ENOENT') return unanswered(false) }
  end = performance.now() + timeout
  while (same() && performance.now() < end) {
    const result = receive()
    if (result) return result
    await sleep(interval)
  }
  return receive() ?? unanswered(false)
}

export async function main(argv, options = {}) {
  const json = argv.includes('--json'), stdout = options.stdout ?? console.log, stderr = options.stderr ?? console.error
  let response, command
  try { command = (options.parse ?? itemCommand)(argv) }
  catch (e) { response = refusal('invalid_argument', e.message) }
  if (!response) {
    command.id ??= randomUUID()
    try { response = await send(command, options) }
    catch { response = noAnswer({ write: true, ...command }) }
  }
  if (response.outcome !== 'written') {
    const { error } = response
    stderr(json ? JSON.stringify({ ok: false, error }) : error.message.replace(/\s+/g, ' '))
    return response.outcome === 'unknown' ? 2 : 1
  }
  const result = response.result
  stdout(json ? JSON.stringify({ ok: true, result }) : itemText(command.command, result))
  return command.command === 'request.show' && result.outcome === 'unknown' ? 2 : 0
}
