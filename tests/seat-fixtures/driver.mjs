import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSeatStore } from '../../core/seat/store.mjs'
import { createSeatDriver } from '../../core/seat/driver.mjs'

export const samples = readFileSync(new URL('hook-samples.jsonl', import.meta.url), 'utf8')
  .trimEnd().split('\n').map(s => JSON.parse(s))
export function fixture(t, hooks = true, limits = {}, roomReady) {
  const root = mkdtempSync(join(tmpdir(), 'seat-round-')), spool = join(root, 'in')
  mkdirSync(spool, { mode:0o700 })
  const dbPath = join(root, 'seat.db')
  let store, driver, now = 100, seq = 0
  const states = new Map(), sent = [], stops = []
  const terminal = {
    // As the real one: "error" is a word of its own, and neither idle nor busy.
    async inspect(h) { const s = states.get(h.label); return { ...s, ...(s.status === 'error' ? { idle:false, failed:true } : {}) } },
    async send(h, text, { turnOver = false } = {}) {
      const s = states.get(h.label)
      if (!s.alive || !(s.status === 'error' ? turnOver : s.idle)) throw Object.assign(Error('not_idle'), { notSent:true })
      sent.push({ seat:h.label, text }); s.idle = false; s.status = 'working'
      return { turn:s.turn, started:true }
    },
    async interrupt(h) { stops.push(h.label); return { outcome:'stopped' } }
  }
  function open() {
    store = openSeatStore(dbPath)
    driver = createSeatDriver({ store, terminal, spool, roomReady, clock:() => now, limits:{ eventTimeoutMs:100, ...limits } })
  }
  function add(id, hooked = true) {
    states.set(id, { alive:true, idle:true, turn:3, status:'idle' })
    return driver.addSeat({ id, handle:{ address:'t' + states.size, created:9, label:id }, hooks:hooked })
  }
  open(); add('a',hooks)
  t.after(() => { store.close(); rmSync(root, { recursive:true, force:true }) })
  function put(name, fields = {}, id = 'a', at = now) {
    const proto = samples.find(x => x.hook_event_name === name)
    const { _ask:ask, ...given } = fields
    const event = { ...(proto ?? { session_id:samples[0].session_id, cwd:samples[0].cwd, hook_event_name:name }), ...given }
    const file = String(++seq).padStart(6,'0') + '.json'
    writeFileSync(join(spool, file), JSON.stringify({ seat:id, at, ...(ask ? { ask } : {}), event }))
    return file
  }
  return { get d() { return driver }, get s() { return store }, states, spool, terminal, sent, stops, add, put,
    // What the waiting hook of this ask would have printed by now; null while it waits.
    told(ask) { try { return readFileSync(join(spool, 'answers', ask + '.json'), 'utf8') } catch { return null } },
    restart() { store.close(); open() },
    elapse(ms) { now += ms },
    enqueue:(body, options, id = 'a') => driver.enqueue(id, body, options),
    rows:(id = 'a') => driver.outbox(id),
    seat:(id = 'a') => store.seat(id), tick:() => driver.tick()
  }
}
