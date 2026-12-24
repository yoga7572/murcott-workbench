// Agents in panes: a tab that runs a coding CLI is one seat, and the seat has the tab's id.
// The CLI is the person's own, started as they would start it, plus a settings file whose hooks only
// report. Nothing here presses a key or answers a dialog.
import { join } from 'node:path'
import { after as wait } from '../after.mjs'
import { RpcError } from '../rpc/host.mjs'
import { createSeatDriver } from '../seat/driver.mjs'
import { writeHookSettings } from '../seat/hooks.mjs'
import { openSeatStore } from '../seat/store.mjs'
import { agentStatus, face } from './status.mjs'

// core/terminal/attach.mjs names a terminal "t7@<created>"; the seat's adapter wants the parts and the label.
function seatHandle(handle, label) {
  const m = /^(t[1-9][0-9a-z]*)@([0-9]{1,15})$/.exec(handle)
  if (!m) throw Error('not a terminal handle')
  return { address: m[1], created: Number(m[2]), label }
}

// `dir`: a private folder for the hook files. `db`: the seats' database. `terminal`: core/terminal/herdr.mjs.
// `find`: () => { agentId: full path }.
export function openAgents({ dir, db, terminal, find, everyMs = 500, clock = Date.now, limits, after = wait,
  log = text => console.error('murcott agents: ' + text) }) {
  // One settings file and one spool for all: neither names a seat. Which seat an event belongs to comes
  // from the environment of the terminal it was sent from.
  const spool = join(dir, 'spool')
  const hooks = writeHookSettings({ dir: join(dir, 'hooks'), spool })
  const store = openSeatStore(db)
  // The driver has no way to remove a seat, and looks at every seat the store names on every round.
  // So the store it gets names only those that have a tab; the others keep their history.
  const seated = new Set()
  const driver = createSeatDriver({ terminal, spool, clock, limits,
    store: { ...store, seats: () => store.seats().filter(s => seated.has(s.id)) } })
  const shown = new Map(), launches = new Set()
  let changed = () => {}, cancel = null, closed = false, said = null

  const look = () => Promise.resolve().then(find).catch(e => { report(e); return {} })
  let installed = look()

  function report(error) {
    const text = String(error?.message ?? error)
    if (closed || text === said) return // the same trouble every round is said once
    said = text
    log(text)
  }
  // What a CLI reports before its seat exists would be filed as nobody's, so rounds wait for launches.
  async function round() {
    await Promise.allSettled(launches)
    if (closed) return
    try { for (const w of (await driver.tick()).warnings) report('unreadable hook event ' + w.file) } catch (e) { report(e) }
  }
  function wake() {
    if (closed || cancel || !seated.size) return
    cancel = after(everyMs, async () => { await round(); cancel = null; wake() })
  }
  driver.subscribe(({ type, seatId }) => {
    if (type !== 'seat' || closed || !shown.has(seatId)) return
    const now = face(store.seat(seatId))
    if (now === shown.get(seatId)) return
    shown.set(seatId, now)
    changed(seatId)
  })
  function sit(id, handle) {
    const seat = driver.addSeat({ id, handle: seatHandle(handle, id), hooks: true })
    seated.add(id)
    shown.set(id, face(seat))
    wake()
  }
  // The terminal is over. What waited is cancelled, and the driver sees the end itself and settles
  // what was under way. Two rounds: the one already running may have looked before the end.
  async function leave(id) {
    shown.delete(id)
    seated.add(id)
    try {
      for (const row of driver.outbox(id)) if (row.status === 'queued') driver.cancel(row.id)
      await round(); await round()
    } catch (e) { report(e) }
    seated.delete(id)
  }

  return {
    seats: driver,
    installed: async () => Object.keys(await installed),
    refresh: async () => Object.keys(await (installed = look())),
    // `create` starts the terminal with what it is given. The seat exists before anybody hears of the tab.
    async launch({ id, agent, prompt }, create) {
      const file = (await installed)[agent]
      if (!file) throw new RpcError('agent_not_installed', `Agent ${agent} is not installed on this host.`)
      const text = prompt?.trim()
      const made = create({
        // After "--" a prompt that begins with a dash is still a prompt.
        argv: [file, '--settings', hooks.settingsPath, ...(text ? ['--', text] : [])],
        env: { ...hooks.env, MURCOTT_SEAT: id }, labels: { murcott_dispatch: id }
      }).then(made => { sit(id, made.handle); return made })
      launches.add(made)
      try { return await made } finally { launches.delete(made) }
    },
    // Once, when the tabs are known: `open` is [{ id, handle }], and `changed(id)` is called whenever
    // the tab of that seat looks different.
    start({ open, changed: tell }) {
      changed = tell
      for (const { id, handle } of open) try { sit(id, handle) } catch (e) { report(e) }
      for (const s of store.seats()) {
        if (!seated.has(s.id) && !s.fault && s.state !== 'ended') void leave(s.id)
      }
    },
    left(id) { return shown.has(id) ? leave(id) : Promise.resolve() },
    status: (id, pane) => shown.has(id) ? agentStatus(store.seat(id), pane) : null,
    close() {
      if (closed) return
      closed = true
      cancel?.()
      store.close()
    }
  }
}
