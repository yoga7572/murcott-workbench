// What a CLI leaves running after its turn, such as a test run or a dev server. It ends with the CLI.
// Each is { id, type, description }. The command itself is not kept: it may hold a secret.
const OVER = new Set(['completed', 'failed', 'killed', 'stopped', 'cancelled'])
const text = (v, most) => typeof v === 'string' && v.trim() ? [...v.trim().replace(/\s+/gu, ' ')].slice(0, most).join('') : null
const row = (id, type, description) => ({ id, type: text(type, 40) ?? 'task', description: text(description, 160) })

// `background_tasks` of a Stop. One without a word on how it is doing counts as running.
export function stillRunning(tasks) {
  const live = new Map()
  for (const t of tasks) if (typeof t?.id === 'string' && t.id.trim() && !OVER.has(t.status) && !live.has(t.id))
    live.set(t.id, row(t.id, t.type, t.description))
  return [...live.values()]
}

// A command that was started in the background, or sent there: the CLI's answer names it.
export function startedInBackground(event) {
  const id = event?.tool_response?.backgroundTaskId
  return typeof id === 'string' && id.trim() ? row(id, 'shell', event.tool_input?.description) : null
}

// The CLI can set itself a time to go on (ScheduleWakeup, an hour ahead at most). One that is started again
// does not know of it any more, while the repeating jobs of CronCreate are taken along (seen with the real
// CLI, 2026-12-25). `undefined`: the event says nothing of it; null: called off.
const WAKE_SLACK_MS = 10 * 60 * 1000
export function wakeupOf(event) {
  const r = event?.tool_name === 'ScheduleWakeup' && !event.agent_id ? event.tool_response : null
  if (r?.stopped === true) return null
  return Number.isSafeInteger(r?.scheduledFor) && r.scheduledFor > 0
    ? { at: r.scheduledFor, description: text(event.tool_input?.reason, 160) } : undefined
}
// One this late has not come: the CLI dropped it without a word.
export const missed = (wakeup, now) => now > wakeup.at + WAKE_SLACK_MS
/** All that goes on, or is still to come, after the turn of a seat, and that ends with its CLI. */
export const leftBy = seat => [...seat.background ?? [], ...(seat.wakeup ? [row('wakeup', 'scheduled wake-up', seat.wakeup.description)] : [])]

// Private ordering evidence for the lifetime of one CLI. The seat still exposes only its list.
// The hook writer names its spool files in capture order within a millisecond; reading one
// later does not make it newer. These statements run in the same transaction as the seat edit.
export function backgroundFacts(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS background_cuts (
      seat TEXT NOT NULL, session TEXT NOT NULL, prompt TEXT NOT NULL, at INTEGER NOT NULL, file TEXT NOT NULL,
      PRIMARY KEY(seat,session,prompt)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS background_latest ON background_cuts(seat,at,file);
    CREATE TABLE IF NOT EXISTS background_starts (
      seat TEXT NOT NULL, session TEXT NOT NULL, receipt TEXT NOT NULL, task TEXT NOT NULL, at INTEGER NOT NULL, file TEXT NOT NULL,
      PRIMARY KEY(seat,session,receipt)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS background_recent ON background_starts(seat,at,file);
  `)
  const latest = db.prepare('SELECT at,file,prompt FROM background_cuts WHERE seat=? ORDER BY at DESC,file DESC LIMIT 1')
  const closed = db.prepare('SELECT 1 FROM background_cuts WHERE seat=? AND session=? AND prompt=?')
  const cut = db.prepare('INSERT INTO background_cuts VALUES(?,?,?,?,?) ON CONFLICT DO UPDATE SET at=excluded.at,file=excluded.file')
  const note = db.prepare('INSERT INTO background_starts VALUES(?,?,?,?,?,?) ON CONFLICT DO NOTHING')
  const newer = db.prepare('SELECT DISTINCT task FROM background_starts WHERE seat=? AND (at,file)>(?,?)')
  const clear = ['background_cuts','background_starts'].map(t => db.prepare('DELETE FROM ' + t + ' WHERE seat=?'))
  const superseded = (seat,at,file) => {
    const last = latest.get(seat)
    return last && (last.at > at || last.at === at && last.file >= file)
  }
  // A Stop hook of the person's own may send the CLI on after its Stop: the same turn, with the same
  // prompt and no new submit, which stops again later. `current` is null between the two.
  const goesOn = (seat,prompt,current) => {
    const last = !current && latest.get(seat)
    return !current && (!last || last.prompt === prompt)
  }
  return {
    reset(seat) { for (const remove of clear) remove.run(seat) },
    start(seat,e,task,at,file,current) {
      const agent = typeof e.agent_id === 'string' && e.agent_id || null
      const prompt = typeof e.prompt_id === 'string' && e.prompt_id || null
      const call = typeof e.tool_use_id === 'string' && e.tool_use_id || null
      if (superseded(seat,at,file) || (!agent && prompt && closed.get(seat,e.session_id,prompt) && !goesOn(seat,prompt,current))) return false
      const receipt = JSON.stringify([agent,call,task])
      return note.run(seat,e.session_id,receipt,task,at,file).changes !== 0
    },
    snapshot(seat,e,prior,at,file,current) {
      if (superseded(seat,at,file) || e.prompt_id !== current && !goesOn(seat,e.prompt_id,current)) return prior
      cut.run(seat,e.session_id,e.prompt_id,at,file)
      const live = stillRunning(e.background_tasks), included = new Set(live.map(t => t.id))
      const after = new Set(newer.all(seat,at,file).map(r => r.task))
      return live.concat(prior.filter(t => after.has(t.id) && !included.has(t.id)))
    }
  }
}
