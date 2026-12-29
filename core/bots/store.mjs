// Database owned by this host; all catalog writes (including home reservations) are serialized.
import { DatabaseSync } from 'node:sqlite'

export function openStore(path) {
  const db = new DatabaseSync(path)
  try {
    db.exec(`PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS bot_group_catalog (
        slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL UNIQUE, root TEXT NOT NULL, at INTEGER NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS bot_home_catalog (
        id TEXT PRIMARY KEY, folder TEXT UNIQUE NOT NULL, ownerKind TEXT NOT NULL, ownerId TEXT NOT NULL,
        name TEXT NOT NULL, agent TEXT, stamp TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL,
        UNIQUE(ownerKind,ownerId)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS bot_home_notes (
        id TEXT PRIMARY KEY REFERENCES bot_home_catalog(id), record TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS bot_registry (
        id TEXT PRIMARY KEY, nameKey TEXT UNIQUE NOT NULL,
        home TEXT UNIQUE NOT NULL REFERENCES bot_home_catalog(id), record TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS bot_items_seen (
        botId TEXT PRIMARY KEY, eventId INTEGER NOT NULL CHECK(eventId>=0)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS bot_chats (
        botId TEXT PRIMARY KEY, sessionId TEXT UNIQUE NOT NULL, seatId TEXT UNIQUE
      ) STRICT;`)
    // Set while a running CLI still has to be started again with what the person picked since.
    const columns = db.prepare('PRAGMA table_info(bot_chats)').all().map(c => c.name)
    if (!columns.includes('renew')) db.exec('ALTER TABLE bot_chats ADD COLUMN renew INTEGER NOT NULL DEFAULT 0')
    // The Home's launch choice and any outstanding request. Neither belongs in the bot's
    // settings, which also supply the other conversations that it takes part in.
    if (!columns.includes('homeLaunch')) db.exec('ALTER TABLE bot_chats ADD COLUMN homeLaunch TEXT')
    if (!columns.includes('modelChange')) db.exec('ALTER TABLE bot_chats ADD COLUMN modelChange TEXT')
  } catch (e) { db.close(); throw e }
  const one = (sql, ...args) => db.prepare(sql).get(...args)
  const many = (sql, ...args) => db.prepare(sql).all(...args)
  const exec = (sql, ...args) => db.prepare(sql).run(...args)
  return {
    one, many, exec, close: () => db.close(),
    write(work) {
      const compensate = []
      db.exec('BEGIN IMMEDIATE')
      try {
        const result = work(fn => compensate.push(fn))
        db.exec('COMMIT')
        return result
      } catch (e) {
        db.exec('ROLLBACK')
        for (const undo of compensate.reverse()) undo()
        throw e
      }
    }
  }
}
