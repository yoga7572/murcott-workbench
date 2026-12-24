import { journalSchemas } from './lib/session-lib.generated.mjs'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'

// Position orders first appearances; the independent change head also advances for revisions,
// tombstones, dispatch receipts and ownership changes. Keep a bounded replay window, not a transcript log.
export const REPLAY = 512
export function openJournal(path) {
  const db = new DatabaseSync(path)
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY, data TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS offsets(seat TEXT PRIMARY KEY, sid TEXT NOT NULL, last INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS entries(sid TEXT, key TEXT, pos INTEGER NOT NULL, value TEXT NOT NULL, PRIMARY KEY(sid,key)) STRICT;
    CREATE INDEX IF NOT EXISTS by_pos ON entries(sid,pos);
    CREATE TABLE IF NOT EXISTS changes(sid TEXT, seq INTEGER, kind TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(sid,seq)) STRICT;
    CREATE TABLE IF NOT EXISTS native_turn(seat TEXT, cli TEXT, pid TEXT, key TEXT NOT NULL, PRIMARY KEY(seat,cli,pid)) STRICT;
    CREATE TABLE IF NOT EXISTS receipts(sid TEXT, key TEXT, value TEXT NOT NULL, PRIMARY KEY(sid,key)) STRICT;`)
  const q = query => db.prepare(query)
  const read = row => row ? JSON.parse(row.value) : null
  function tx(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const v = fn(); db.exec('COMMIT'); return v } catch (err) { db.exec('ROLLBACK'); throw err }
  }
  const get = id => read(q('SELECT data AS value FROM sessions WHERE id=?').get(id))
  const entry = (s,k) => read(q('SELECT value FROM entries WHERE sid=? AND key=?').get(s.id,k))
  const receipt = (s,k) => read(q('SELECT value FROM receipts WHERE sid=? AND key=?').get(s.id,k))
  function change(s,kind,key,value) {
    q('INSERT INTO changes VALUES (?,?,?,?,?)').run(s.id,++s.head,kind,key,JSON.stringify(value))
    q('DELETE FROM changes WHERE sid=? AND seq<=?').run(s.id,s.head-REPLAY)
  }
  // `linkage`: fields beside the body. One given as undefined is taken off the row.
  function set(s,key,body,at,turn = null,linkage = {}) {
    const old = entry(s,key)
    if (old && isDeepStrictEqual(old.body,body) && Object.entries(linkage).every(([k,v]) => old[k] === v)) return
    const row = {...old,...linkage,itemId:key, sequence:old?.sequence ?? s.head+1, revision:(old?.revision ?? 0)+1,
      observedAt:old?.observedAt ?? at, turnScope:linkage.turnScope ?? old?.turnScope ?? (turn ? {kind:'turn',turnItemId:turn} : {kind:'thread'}), body}
    if (body.kind === 'tool-call') journalSchemas.AgentJournalRenderItemSchema.parse(row)
    q('INSERT OR REPLACE INTO entries VALUES (?,?,?,?)').run(s.id,key,row.sequence,JSON.stringify(row))
    change(s,'item',key,row)
  }
  function remove(s,key) {
    if (q('DELETE FROM entries WHERE sid=? AND key=?').run(s.id,key).changes) change(s,'remove',key,null)
  }
  function putReceipt(s,row) {
    const key = row.clientMessageId
    if (isDeepStrictEqual(receipt(s,key),row)) return
    q('INSERT OR REPLACE INTO receipts VALUES(?,?,?)').run(s.id,key,JSON.stringify(row))
    change(s,'submission',key,row)
  }
  return {db,q,get,entry,set,remove,receipt,putReceipt,change,tx,
    save:s => q('INSERT OR REPLACE INTO sessions VALUES(?,?)').run(s.id,JSON.stringify(s)),
    rows:s => q('SELECT value FROM entries WHERE sid=? ORDER BY pos').all(s.id).map(read),
    offset:seat => q('SELECT * FROM offsets WHERE seat=?').get(seat),
    advance:(seat,id,last) => q('INSERT OR REPLACE INTO offsets VALUES(?,?,?)').run(seat,id,last),
    close:() => db.close()}
}
