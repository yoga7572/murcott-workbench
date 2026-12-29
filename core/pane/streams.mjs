import { StringDecoder } from 'node:string_decoder'
import { scanVisible } from './folder-ask.mjs'
import { Op, decodeFrame, encodeFrame, jsonFrame, readObject, uint } from './frames.mjs'

export const viewportOK = v => !!v && [v.cols, v.rows].every(n => uint(n, 65535) && n > 0)
const FOLDER_HINT = '\x1b[2m' + [
  '終端還在啟動。若 macOS 詢問是否讓 Murcott 讀取這個資料夾，請核對位置後自行決定。',
  '沒有看到詢問時，請稍候。',
  'The terminal is still starting. If macOS asks for folder access, check the folder before you decide.',
  'If there is no prompt, please wait.'
].join('\r\n') + '\x1b[0m'
const maxId = 0xffffffff
const requireValue = (value, message) => { if (!value) throw new Error(message) }
// How the backend says that a terminal is over, or that it does not know it any more. The page has its own
// sentence for this name (TERMINAL_ENDED_MARKER in terminal-pane/errors/terminal-error-display.ts).
const over = e => ['finished', 'not_found'].includes(e?.kind)
const ENDED = 'terminal_has_ended'
const detach = io => { if (io) Promise.resolve().then(() => io.detach()).catch(() => {}) }

// One instance belongs to one connection. A slot object, not just its numeric
// id, owns callbacks: an older attach may finish after a replacement/abort.
export function createPaneStreams({ terminals, send, folderAsks, projectExited, resolve = terminal => ({ handle: terminal }) }) {
  const slots = new Map()
  let closed = false, cursor = 0
  const active = s => !closed && slots.get(s.id) === s
  function drop(s) {
    if (!s || !active(s)) return
    s.stopAsk?.()
    slots.delete(s.id)
    const io = s.io
    s.io = null
    detach(io)
  }
  function signalError(id, message) {
    if (closed) return
    send.binary(encodeFrame({ opcode: Op.Error, streamId: id, seq: cursor++, payload: Buffer.from(message) }))
    send.text({ type: 'error', streamId: id, message })
    if (id) send.text({ type: 'end', streamId: id, verdict: 'unverifiable' })
  }
  function fail(s, error) {
    if (!active(s)) return
    drop(s)
    signalError(s.id, error?.message || 'terminal_stream_failed')
  }
  function run(s, work) {
    const op = s.tail.then(() => active(s) ? work() : undefined)
    s.tail = op.catch(e => fail(s, e))
    return op
  }
  function output(s, io, text, raw) {
    if (!text) return
    const payload = Buffer.from(text)
    s.seq += text.length
    if (s.acks) s.credit.push({ io, wire: payload.length, raw, end: s.seq })
    send.binary(encodeFrame({ opcode: Op.Output, streamId: s.id, seq: s.seq, payload }))
    if (!s.acks) io.consumed(raw)
  }
  function ack(s, bytes) {
    requireValue(uint(bytes, Number.MAX_SAFE_INTEGER), 'invalid_ack')
    while (bytes > 0 && s.head < s.credit.length) {
      const rec = s.credit[s.head]
      const used = Math.min(bytes, rec.wire)
      bytes -= used
      rec.wire -= used
      if (rec.wire !== 0) break
      s.head++
      if (rec.io === s.io) rec.io.consumed(rec.raw)
    }
    if (s.head > 256 || s.head === s.credit.length) {
      s.credit = s.credit.slice(s.head)
      s.head = 0
    }
  }
  // The terminal backend counts history in lines; the page keeps 5000 of them, so that is what a
  // window that comes back, or a tab that is shown again, is given.
  const HISTORY_LINES = 5000
  const FRESH = '\x1bc' // full reset: screen, scrollback and modes
  function snapshot(s, request, image = FRESH) {
    const info = { kind: 'scrollback', cols: s.cols, rows: s.rows, displayMode: 'desktop',
      seq: s.seq, cwd: s.meta.cwd ?? '', source: 'headless', oscLinks: [],
      kittyKeyboardFlags: 0, truncated: false, truncatedByByteBudget: false, scrollbackRows: 0 }
    if (request?.requestId != null) info.requestId = request.requestId
    send.binary(jsonFrame(Op.SnapshotStart, s.id, info, cursor++))
    // What the backend sends after this is written for a terminal that has shown nothing yet. The
    // page keeps the same one across tab switches, so the image it is given is "make it new";
    // without that every return to a tab adds another copy of the history.
    send.binary(encodeFrame({ opcode: Op.SnapshotChunk, streamId: s.id, seq: cursor++, payload: Buffer.from(image) }))
    send.binary(encodeFrame({ opcode: Op.SnapshotEnd, streamId: s.id, seq: cursor++ }))
  }
  async function attach(s, first, request) {
    s.stopAsk?.()
    const old = s.io
    s.io = null
    if (old) await old.detach()
    if (!active(s)) return
    if (first) s.meta = await resolve(s.terminal)
    if (!active(s)) return
    requireValue(s.meta?.handle, 'terminal_handle_stale')
    const io = await terminals.attach(s.meta.handle, { cols: s.cols, rows: s.rows, history: HISTORY_LINES })
      .catch(e => { throw over(e) ? new Error(ENDED) : e })
    if (!active(s)) { detach(io); return }
    s.io = io
    if (first) {
      send.text({ type: 'subscribed', streamId: s.id, terminal: s.terminal, cols: s.cols, rows: s.rows,
        launchResult: { ptyId: s.meta.ptyId ?? '', incarnationId: s.meta.incarnationId ?? '' },
        displayMode: 'desktop', capabilities: s.acks ? { ackOutput: 1 } : {}, inputLedgerId: '', truncated: false })
    }
    snapshot(s, request)
    const decoder = new StringDecoder('utf8')
    let pending = 0
    const live = () => active(s) && s.io === io
    let parser = 'ground', refreshing = false
    const show = () => {
      if (!live()) return
      try { snapshot(s, null, FRESH + FOLDER_HINT) } catch (error) { fail(s, error) }
    }
    const ask = folderAsks?.watch(s.meta.handle, show, () => {
      if (!live()) return
      // Fence callbacks immediately, even when a resize or input owns the queue.
      // Leave the old io available to that operation; attach releases it in turn.
      refreshing = true
      run(s, () => live() ? attach(s, false) : undefined)
    })
    s.stopAsk = ask?.stop
    io.onClose(event => {
      if (!live()) return
      try {
        s.stopAsk?.()
        if (event.reason === 'ended') {
          folderAsks?.ended(s.meta.handle)
          output(s, io, decoder.end(), pending)
          slots.delete(s.id)
          // Only the backend can report an exit. A detach, lost socket or client close
          // never reaches this branch. A failed handoff leaves the normal exit notice.
          if (s.meta.projectClaude && projectExited) void projectExited(s.meta, event).catch(() => {})
          send.text({ type: 'end', streamId: s.id, verdict: 'exited' })
        } else {
          slots.delete(s.id)
          signalError(s.id, event.reason === 'lost' ? 'terminal_connection_lost' : 'terminal_detached')
        }
      } catch (error) { fail(s, error) }
    })
    io.onData(bytes => {
      if (!live() || refreshing) return
      try {
        const text = decoder.write(bytes)
        const held = decoder.lastNeed ? decoder.lastTotal - decoder.lastNeed : 0
        const raw = pending + bytes.length - held
        pending = held
        if (ask?.waiting) {
          const next = scanVisible(text, parser)
          parser = next.state
          if (next.visible) ask.visible()
          if (refreshing) return // The authoritative repaint includes this batch.
        }
        output(s, io, text, raw)
        // A control-only repaint could erase the notice or switch screens.
        if (ask?.showing && text) show()
      } catch (error) { fail(s, error) }
    })
    ask?.arm()
  }
  async function resize(s, v) {
    requireValue(viewportOK(v), 'invalid_viewport')
    await s.io.resize(v.cols, v.rows)
    if (!active(s)) return
    s.cols = v.cols; s.rows = v.rows
    send.binary(jsonFrame(Op.Resized, s.id, { cols: s.cols, rows: s.rows, displayMode: 'desktop',
      reason: 'apply-layout', seq: ++s.resizeSeq }, cursor++))
  }
  async function receive(bytes) {
    if (closed) return
    const f = decodeFrame(bytes)
    let id = f.streamId ?? 0, owner
    try {
      requireValue(!f.error, f.error)
      if (f.opcode === Op.Subscribe) {
        const p = readObject(f.payload)
        requireValue(id === 0 && uint(p?.streamId, maxId) && p.streamId > 0, 'invalid_subscribe')
        id = p.streamId
        drop(slots.get(id))
        requireValue(slots.size < 128, 'terminal_stream_limit_exceeded')
        requireValue(typeof p.terminal === 'string' && p.terminal && (!p.viewport || viewportOK(p.viewport)), 'invalid_subscribe')
        owner = { id, terminal: p.terminal, client: p.client?.id, seq: 0, resizeSeq: 0, head: 0, credit: [],
          acks: p.capabilities?.ackOutput === 1, cols: p.viewport?.cols ?? 80, rows: p.viewport?.rows ?? 24,
          tail: Promise.resolve() }
        slots.set(id, owner)
        await run(owner, () => attach(owner, true))
        return
      }
      const s = owner = slots.get(id)
      if (!s) return
      if (f.opcode === Op.Unsubscribe) { drop(s); return }
      await run(s, async () => {
        if (f.opcode === Op.Input) return (f.flags & 1) ? s.io.writeAutomatic(f.payload) : s.io.write(f.payload)
        if (f.opcode === Op.Resize) return resize(s, readObject(f.payload))
        if (f.opcode === Op.Ack) return ack(s, readObject(f.payload)?.bytes)
        if (f.opcode === Op.SnapshotRequest) {
          const p = readObject(f.payload)
          requireValue(p && (p.requestId == null || (uint(p.requestId, Number.MAX_SAFE_INTEGER) && p.requestId > 0)), 'invalid_snapshot_request')
          return attach(s, false, p)
        }
        // The desktop sends a compatibility Resize after ClaimViewport even
        // without negotiating claims. Do not pretend to grant ownership.
        if (f.opcode === Op.ClaimViewport) return
        throw new Error('unsupported_frame')
      })
    } catch (error) {
      // run() already terminates its owner; never touch a successor here.
      if (!owner) {
        drop(slots.get(id))
        signalError(id, error.message)
      }
    }
  }
  function find(terminal, client) {
    return [...slots.values()].find(s => s.terminal === terminal && (!client || client === s.client))
  }
  return {
    receive,
    has: (terminal, client) => !!find(terminal, client),
    async write(terminal, bytes, client, guard) {
      const s = find(terminal, client)
      if (!s) return false
      const write = async () => {
        if (!active(s)) return false
        await s.io.write(bytes)
        return true
      }
      return (await run(s, () => guard ? guard(s.meta, write) : write())) === true
    },
    async updateViewport(terminal, v, client) {
      const s = find(terminal, client)
      if (!s) return false
      return (await run(s, async () => { await resize(s, v); return true })) === true
    },
    close() {
      for (const s of slots.values()) drop(s)
      closed = true
    }
  }
}
