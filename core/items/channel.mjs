// An opt-in companion keeps raw conversation files outside the app sandbox.
// One private local socket per launch. No HTTP server, terminal access or command API.
import { createConnection, createServer } from 'node:net'
import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { chmodSync } from 'node:fs'
import { referenceAnswers } from './references.mjs'
const limit = 2 * 1024 * 1024

const unavailable = { status:'unavailable' }
function oneMessage(socket, max, handle) {
  let text = ''
  socket.setEncoding('utf8').setTimeout(5000, () => socket.destroy())
  socket.on('data', part => {
    text += part
    if (Buffer.byteLength(text) > max) socket.destroy()
  })
  socket.on('end', () => {
    try { handle(JSON.parse(text)) } catch { socket.destroy() }
  })
}

export async function boardChannel({ directory, board, readOnly = false }) {
  // Keep the local socket inside the private directory, including long macOS build paths.
  const socket = join(directory, 'item')
  const key = randomBytes(32).toString('hex')
  const server = createServer({ allowHalfOpen: true }, peer => {
    peer.on('error', () => {})
    oneMessage(peer, 8192, msg => {
      let result = unavailable
      if (msg.key === key) {
        if (msg.action === 'board') result = { status:'ready', cards:board.sync() }
        if (msg.action === 'decide' && !readOnly) result = board.decide(msg.input)
      }
      const data = JSON.stringify(result)
      peer.end(Buffer.byteLength(data) <= limit ? data : JSON.stringify(unavailable))
    })
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(socket, resolve))
  chmodSync(socket, 0o600)
  return { config: JSON.stringify({ socket, key }), close: () => server.close() }
}

function exchange({ socket, key }, action, input) {
  return new Promise(resolve => {
    const peer = createConnection({ path:socket })
    peer.on('error', () => resolve(unavailable))
    peer.on('close', () => resolve(unavailable))
    oneMessage(peer, limit, resolve)
    peer.end(JSON.stringify({ key, action, input }))
  })
}

// Send changed views only. The companion checks the revision against the original
// source once more after the macOS confirmation, before committing the answer.
export function connectItems(child, config, confirm, requestBoard = exchange) {
  const channel = 'linked-items', binding = JSON.parse(config)
  let last, grant, refreshing = false, answering = false, closed = false, prompting = false
  function send(reply, request) {
    const key = JSON.stringify(reply.cards)
    if ((request || last !== key) && !closed && child.connected) {
      last = key
      child.send({ channel, request, status:reply.cards ? reply.status : 'offline', cards:reply.cards }, () => {})
    }
  }
  async function refresh() {
    if (refreshing || answering || closed) return
    refreshing = true
    try {
      const result = await requestBoard(binding, 'board')
      if (!answering) send(result)
    } catch { send(unavailable) }
    finally { refreshing = false }
  }
  const timer = setInterval(refresh, 1800)
  child.on('message', async msg => {
    if (msg?.channel !== channel || !msg.request || answering || closed) return
    answering = true
    try {
      const { uid, revision, text, permit } = msg
      if (!grant || permit !== grant.permit || uid !== grant.uid || revision !== grant.revision ||
          text !== grant.text) return send({ status:'stale', cards:[] }, msg.request)
      grant = undefined
      const current = await requestBoard(binding, 'board')
      if (current.status !== 'ready') return send(unavailable,msg.request)
      if (referenceAnswers(current.cards).has(uid)) return send({ ...current, status:'stale' },msg.request)
      if (!closed) send(await requestBoard(binding, 'decide', { uid, revision, text }), msg.request)
    } catch { send(unavailable, msg.request) }
    finally { answering = false }
  })
  child.once('exit', () => { closed = true; clearInterval(timer) })
  void refresh()
  // Wait for the person before starting a timed RPC. No late dialog can publish
  // an answer after the caller has already reported failure.
  return async ({ uid, text } = {}) => {
    if (prompting || closed || typeof uid !== 'string' || typeof text !== 'string')
      throw Error('Check the current question and connection.')
    prompting = true
    grant = undefined
    try {
      const current = await requestBoard(binding, 'board')
      if (current.status !== 'ready') throw Error('The linked source is unavailable.')
      const card = current.cards.find(c => c.uid === uid)
      if (!card) return null
      if (card.decision || referenceAnswers(current.cards).has(uid) || !text.trim() || text.length > 600)
        throw Error('Only a short text reply to an open question is supported.')
      if (!await confirm([card.title, card.question, text.trim()].join('\n\n'))) return false
      const permit = randomBytes(24).toString('hex')
      grant = { uid, text:text.trim(), revision:card.revision, permit }
      return permit
    } finally { prompting = false }
  }
}
