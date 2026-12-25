// Which conversation of the CLI a new seat should go on with. A chat keeps its own history, but the CLI
// that answers in it only knows what it is started with; this finds the id to start it with.
import { existsSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const TURN = new Set(['outbox_submit', 'owner_turn', 'followup_submit'])
const ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i

// `store` is the seats' store: what each seat's hooks reported stays there after the seat is gone.
// `gaveUp(seat)`: its CLI, asked to go on with a conversation, ended of itself before it began.
export function openPast(path, store, gaveUp) {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS launches(seat TEXT PRIMARY KEY, resume TEXT, transcript TEXT) STRICT`)

  if (!db.prepare('PRAGMA table_info(launches)').all().some(col => col.name === 'config'))
    db.exec('ALTER TABLE launches ADD COLUMN config TEXT')

  // The seat's last conversation that had a turn, or was itself continued. { id, transcript } or null.
  // One the person cleared is not gone back to, also when nothing has been said since.
  function spoken(seat) {
    let last = 0, found = null, begun = false
    for (;;) {
      const events = store.eventsAfter(seat, last, 256)
      for (const e of events) {
        last = e.id
        const start = e.disposition === 'session_start'
        begun ||= start
        if (start && e.payload.source === 'clear') found = null
        if (TURN.has(e.disposition) || (start && e.payload.source === 'resume'))
          found = { id: e.sessionId, transcript: e.payload.transcript_path ?? null }
      }
      if (events.length < 256) return { found, begun }
    }
  }
  return {
    pending: seat => !gaveUp(seat) && db.prepare('SELECT resume FROM launches WHERE seat=?').get(seat)?.resume || null,
    // Null: start a new conversation. Whether the CLI still has the old one is asked by its file being
    // there; the file is not read.
    of(seat) {
      const { found, begun } = spoken(seat), row = db.prepare('SELECT * FROM launches WHERE seat=?').get(seat)
      // It was to go on with one and was closed, or the machine went down, before it began: that one is
      // still wanted. If the CLI ended of itself, trying the same again would only end the same way.
      const last = found ?? (!begun && row?.resume && !gaveUp(seat) ? { id: row.resume, transcript: row.transcript } : null)
      if (!last || !ID.test(last.id)) return null
      if (last.transcript && !existsSync(last.transcript)) return null
      return row?.config ? { ...last, config: row.config } : last
    },
    launched: (seat, resume) => { db.prepare('INSERT OR REPLACE INTO launches(seat,resume,transcript,config) VALUES (?,?,?,?)')
      .run(seat, resume?.id ?? null, resume?.transcript ?? null, resume?.config ?? null) },
    close: () => db.close()
  }
}
