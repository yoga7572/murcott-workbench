import { randomUUID } from 'node:crypto'
import { writeFileSync, renameSync, unlinkSync } from 'node:fs'
import { loadDemo } from './demo.mjs'
import { loadTape } from './tape.mjs'
import { getFallbackResult, isStreamRequest } from './defaults.mjs'

// What a handler wants the page to see, it throws as an RpcError. Anything else is a fault of ours and
// goes out as a bare `handler_error`, so paths and internals in its message never reach the page.
// `unauthorized` is the one code the page treats as "stop reconnecting"; a handler can never produce it.
export class RpcError extends Error {
  /** `data`: what the page needs besides the words, such as the name of a branch that is already there. */
  constructor(code, message, data) {
    super(message)
    this.code = code
    if (data !== undefined) this.data = data
  }
}
function wireError(error) {
  if (!(error instanceof RpcError) || typeof error.code !== 'string' || !error.code ||
      error.code === 'unauthorized') return undefined
  return { code: error.code, message: error.message || 'Request failed', ...(error.data === undefined ? {} : { data: error.data }) }
}

export function createRpcHost({ runtimeId = randomUUID(), demoDir, tapeDir, callsLog, patch } = {}) {
  // Set by whoever holds real data: says whether a recorded or example answer may stand in for this
  // request. A request about one of the user's own projects must not be answered with someone else's.
  let mayStandIn = () => true
  // Which stand-in answers hold nothing made up; they go out as `empty` instead of where they came from.
  let holdsNothing = () => false
  if (typeof runtimeId !== 'string') throw new TypeError('runtimeId must be a string')
  if (patch !== undefined && typeof patch !== 'function') throw new TypeError('patch must be a function')
  const methods = new Map(), streams = new Map()
  const warnings = []
  const demo = loadDemo(demoDir, warnings), tape = loadTape(tapeDir, warnings)

  const counted = new Map()
  const calls = () => [...counted.values()].map(row => ({ ...row }))
  function persistCalls() {
    if (!callsLog) return
    const temporary = callsLog + '.' + randomUUID() + '.tmp'
    try {
      writeFileSync(temporary, calls().map(row => JSON.stringify(row) + '\n').join(''), {
        flag: 'wx', mode: 0o600
      })
      renameSync(temporary, callsLog)
    } catch {
      // A failed snapshot must never turn a valid RPC into a failed one.
      try { unlinkSync(temporary) } catch {}
    }
  }
  persistCalls()
  const label = ({ method, source }) => source !== 'real' && holdsNothing(method) ? 'empty' : source
  function record(method, stream, from) {
    const source = label({ method, source: from })
    const previous = counted.get(method)
    counted.set(method, { method, kind: stream ? 'stream' : 'call',
      count: (previous?.count ?? 0) + 1, source })
    persistCalls()
  }

  function register(table, name, handler) {
    if (typeof name !== 'string' || !name || typeof handler !== 'function') {
      throw new TypeError('method name and handler required')
    }
    table.set(name, handler)
    return host
  }

  function connection({ sendText, sendBinary, close }) {
    let closed = false
    const active = new Map()

    function cleanup(entry) {
      const teardown = entry.teardown
      entry.teardown = null
      try { Promise.resolve(teardown()).catch(() => {}) } catch {}
    }
    function retire(entry) {
      if (entry.done) return
      entry.done = true
      active.delete(entry.id)
      entry.binary.clear()
      entry.controller.abort()
      if (entry.teardown) cleanup(entry)
    }
    function onClose() {
      if (closed) return
      closed = true
      for (const entry of active.values()) retire(entry)
    }
    function deliver(send, payload) {
      if (closed) return
      try { send(payload) } catch {
        onClose()
        try { close?.() } catch {}
      }
    }
    function success(entry, result) {
      if (entry.done) return
      if (patch && entry.source !== 'real') result = patch(entry.method, result, entry.source)
      const encoded = JSON.stringify(result)
      deliver(sendText, JSON.stringify({
        id: entry.id, ok: true, result: encoded === undefined ? null : JSON.parse(encoded),
        _meta: { runtimeId, source: label(entry) }
      }))
    }
    function end(entry) {
      if (entry.done) return
      try { success(entry, { type: 'end' }) } finally { retire(entry) }
    }
    function failure(entry, error = { code: 'handler_error', message: 'Handler failed' }) {
      if (entry.done) return
      try {
        deliver(sendText, JSON.stringify({
          id: entry.id, ok: false, error, _meta: { runtimeId }
        }))
      } finally { retire(entry) }
    }
    function replayResponse(entry, response) {
      if (response.ok) success(entry, response.result)
      else failure(entry, { code: response.error.code, message: response.error.message })
    }
    function replay(entry, fixture) {
      if (!entry.stream) {
        if (entry.source === 'demo') success(entry, fixture.result)
        else replayResponse(entry, fixture.response)
        retire(entry)
      } else if (entry.source === 'demo') {
        for (const event of fixture.events) success(entry, event)
        if (fixture.end === true) end(entry)
      } else {
        for (const event of fixture.events) {
          if (entry.done) break
          if (event.end) end(entry)
          else if (event.binary) deliver(sendBinary, Buffer.from(event.binary))
          else replayResponse(entry, event.response)
        }
      }
    }
    function context(entry) {
      return {
        id: entry.id, runtimeId, signal: entry.controller.signal,
        onBinary(listener) {
          if (!entry.stream || typeof listener !== 'function') throw new TypeError('stream listener required')
          if (entry.done) return () => {}
          entry.binary.add(listener)
          return () => entry.binary.delete(listener)
        },
        // Registered cancellation methods may end only their own connection's stream.
        endSubscription(id) {
          const target = active.get(id)
          if (!target?.stream) return false
          end(target)
          return true
        }
      }
    }
    async function onText(text) {
      if (closed) return
      let request
      try { request = JSON.parse(text) } catch { return }
      if (!request || typeof request.id !== 'string' || typeof request.method !== 'string' ||
          !request.method || active.has(request.id)) return
      const { id, method, params } = request
      const stream = isStreamRequest(method, request.stream)
      const entry = {
        id, method, stream, done: false, source: 'default',
        controller: new AbortController(), binary: new Set(), teardown: null
      }
      active.set(id, entry)
      try {
        // A call that the page may give up on comes as a stream too. Where only a method answers, it
        // gets that one answer, and not a recorded one.
        const once = !stream || (!streams.has(method) && methods.has(method))
        const handler = (once ? methods : streams).get(method)
        if (!handler) {
          const allowed = mayStandIn(method, params) !== false
          const example = allowed ? demo(method, params, stream) : undefined
          const recording = allowed && example === undefined ? tape(method, params, stream) : undefined
          if (example !== undefined || recording !== undefined) {
            entry.source = example !== undefined ? 'demo' : 'tape'
            record(method, stream, entry.source)
            replay(entry, example ?? recording)
          } else {
            record(method, stream, entry.source)
            if (!stream) {
              success(entry, getFallbackResult(method, params))
              retire(entry)
            }
          }
          return
        }
        entry.source = 'real'
        record(method, stream, entry.source)
        const ctx = context(entry)
        if (once) {
          success(entry, await handler(params, ctx))
          retire(entry)
          return
        }
        const teardown = await handler(params, ctx, {
          result: value => {
            try { success(entry, value) } catch { failure(entry) }
          },
          binary: bytes => {
            if (entry.done) return
            try {
              if (!(bytes instanceof Uint8Array || bytes instanceof ArrayBuffer)) throw new TypeError('bytes required')
              deliver(sendBinary, Buffer.from(bytes))
            } catch { failure(entry) }
          },
          end: () => end(entry)
        })
        if (typeof teardown === 'function') {
          entry.teardown = teardown
          if (entry.done) cleanup(entry)
        }
      } catch (error) { failure(entry, wireError(error)) }
    }
    async function onBinary(bytes) {
      if (closed) return
      for (const entry of [...active.values()]) {
        if (!entry.stream || entry.done) continue
        for (const listener of [...entry.binary]) {
          if (entry.done) break
          try { await listener(Buffer.from(bytes)) } catch { failure(entry) }
        }
      }
    }
    return { onText, onBinary, onClose }
  }
  const host = {
    method: (name, handler) => register(methods, name, handler),
    stream: (name, handler) => register(streams, name, handler),
    connection, calls,
    standIn(rule) { if (typeof rule !== 'function') throw new TypeError('rule must be a function'); mayStandIn = rule; return host },
    empty(rule) { if (typeof rule !== 'function') throw new TypeError('rule must be a function'); holdsNothing = rule; return host },
    get warnings() { return warnings.map(warning => ({ ...warning })) }
  }
  return host
}
