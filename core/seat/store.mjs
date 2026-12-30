import { backgroundFacts } from './background.mjs'
import { storedHook } from './tool-events.mjs'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'

const schema = `
  CREATE TABLE IF NOT EXISTS seats (
    id TEXT PRIMARY KEY NOT NULL, handle TEXT NOT NULL, hooks INTEGER NOT NULL CHECK (hooks IN (0,1)),
    state TEXT NOT NULL, hookState TEXT NOT NULL, sessionId TEXT, promptId TEXT, fault TEXT, updatedAt INTEGER NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS native_seats (
    seatId TEXT PRIMARY KEY NOT NULL REFERENCES seats(id), state TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS outbox (
    id INTEGER PRIMARY KEY, seatId TEXT NOT NULL REFERENCES seats(id), body TEXT NOT NULL, origin TEXT NOT NULL,
    dedupeKey TEXT, status TEXT NOT NULL CHECK(status IN ('queued','sending','sent','answered','cancelled','failed','unknown')),
    queuedAt INTEGER NOT NULL, sendAt INTEGER, updatedAt INTEGER NOT NULL,
    sessionId TEXT, promptId TEXT, turn INTEGER, reply TEXT, reason TEXT,
    UNIQUE(seatId,dedupeKey)
  ) STRICT;
  CREATE UNIQUE INDEX IF NOT EXISTS one_in_flight ON outbox(seatId) WHERE status IN ('sending','sent');
  CREATE INDEX IF NOT EXISTS seat_queue ON outbox(seatId,status,id);
  CREATE TABLE IF NOT EXISTS settle (
    seatId TEXT PRIMARY KEY REFERENCES seats(id), untilMs INTEGER
  ) STRICT;
  CREATE TABLE IF NOT EXISTS events (
    id INTEGER PRIMARY KEY, file TEXT UNIQUE NOT NULL, seatId TEXT NOT NULL, at INTEGER NOT NULL,
    sessionId TEXT, promptId TEXT, name TEXT NOT NULL, disposition TEXT NOT NULL, payload TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS asks (
    id TEXT PRIMARY KEY, seatId TEXT NOT NULL, sessionId TEXT NOT NULL, promptId TEXT, agentId TEXT, agentType TEXT,
    kind TEXT NOT NULL, tool TEXT, input TEXT NOT NULL, rules TEXT NOT NULL, askedAt INTEGER NOT NULL,
    waiting INTEGER, state TEXT NOT NULL DEFAULT 'open', outcome TEXT, reply TEXT
  ) STRICT;
  CREATE INDEX IF NOT EXISTS seat_asks ON asks(seatId,state);
  CREATE INDEX IF NOT EXISTS prompt_history ON events(seatId,sessionId,name,promptId);
`
const seatRow = r => {
  if (!r) return r
  const {native,...row}=r
  return {...row,...(native?{native:JSON.parse(native)}:{}),handle:JSON.parse(row.handle),hooks:Boolean(row.hooks),
    permission:JSON.parse(row.permission),subagents:JSON.parse(row.subagents),background:JSON.parse(row.background),wakeup:JSON.parse(row.wakeup)}
}
const boxRow = r => r && ({ ...r, origin:JSON.parse(r.origin), followUps:JSON.parse(r.followUps) })
// `waiting`: 1 while a hook of the CLI waits for the answer, 0 once it no longer does, null if none ever did.
// `reply`: what that hook still has to be told, until it has been written to its answer file.
const askRow = r => r && ({ ...r, input:JSON.parse(r.input), rules:JSON.parse(r.rules), outcome:JSON.parse(r.outcome) })
const key = (s, name) => {
  if (typeof s !== 'string' || !s.trim()) throw Error('invalid ' + name)
}

export function openSeatStore(path) {
  const db = new DatabaseSync(path)
  db.exec('PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;')
  db.exec(schema)
  const stmt = sql => db.prepare(sql)
  const seatQuery='SELECT s.*, n.state AS native FROM seats s LEFT JOIN native_seats n ON n.seatId=s.id'
  const seat = id => seatRow(stmt(seatQuery+' WHERE s.id=?').get(id))
  const item = id => boxRow(stmt('SELECT * FROM outbox WHERE id=?').get(id))
  // No async callbacks: a transaction must never encompass terminal I/O.
  function transaction(fn) {
    db.exec('BEGIN IMMEDIATE')
    try { const value = fn(); db.exec('COMMIT'); return value }
    catch (e) { db.exec('ROLLBACK'); throw e }
  }
  function extend(table, columns) {
    const have = new Set(stmt('PRAGMA table_info(' + table + ')').all().map(row => row.name))
    for (const [name, type] of Object.entries(columns)) {
      if (!have.has(name)) db.exec('ALTER TABLE ' + table + ' ADD COLUMN ' + name + ' ' + type)
    }
  }
  db.exec('CREATE TEMP TABLE chain(seatId TEXT PRIMARY KEY, target INTEGER NOT NULL, pid TEXT) STRICT')
  transaction(() => extend('outbox', { followUps:"TEXT NOT NULL DEFAULT '[]'" }))
  transaction(() => extend('seats', { permission:'TEXT', transcriptPath:'TEXT', cwd:'TEXT', model:'TEXT',
    stateSince:'INTEGER', permissionMode:'TEXT', prompt:'TEXT', lastMessage:'TEXT', subagents:"TEXT NOT NULL DEFAULT '[]'", pause:'TEXT',
    background:"TEXT NOT NULL DEFAULT '[]'", wakeup:'TEXT' }))
  const jsonFields = new Set(['permission','subagents','background','wakeup','followUps','origin'])
  const seatFields = new Set(['permission','permissionMode','transcriptPath','cwd','model','stateSince','prompt','lastMessage','subagents','background','wakeup','state','hookState','sessionId','promptId','fault','pause','updatedAt'])
  const boxFields = new Set(['body','origin','followUps','status','sendAt','updatedAt','sessionId','promptId','turn','reply','reason'])
  function update(table, fields, id, input) {
    const cols = Object.keys(input)
    if (!cols.length || cols.some(k => !fields.has(k))) throw Error('invalid seat store update')
    return stmt('UPDATE ' + table + ' SET ' + cols.map(k => k + '=?').join(',') + ' WHERE id=?')
      .run(...cols.map(k => jsonFields.has(k) && input[k] !== null ? JSON.stringify(input[k]) : input[k]), id).changes
  }
  return {
    background:backgroundFacts(db),
    canResume(seatId,sessionId,at,file) {
      const end = stmt(`SELECT at,file,json_extract(payload,'$.reason') AS reason FROM events
        WHERE seatId=? AND sessionId=? AND disposition IN ('session_start','session_end') ORDER BY id DESC LIMIT 1`).get(seatId,sessionId)
      return end?.reason === 'resume' && (end.at < at || end.at === at && end.file < file)
    },
    // How the last turn ended, unless another has begun since.
    lastTurn:(seatId,sessionId) => stmt(`SELECT name,at,file,promptId FROM events WHERE seatId=? AND sessionId=?
      AND name IN ('UserPromptSubmit','Stop','StopFailure','Interrupt') ORDER BY id DESC LIMIT 1`).get(seatId,sessionId),
    settle:id => stmt('SELECT untilMs FROM settle WHERE seatId=?').get(id),
    hold:(id,untilMs) => stmt('INSERT OR REPLACE INTO settle(seatId,untilMs) VALUES (?,?)').run(id,untilMs),
    unhold:id => stmt('DELETE FROM settle WHERE seatId=?').run(id),
    chain:id => stmt('SELECT target,pid FROM chain WHERE seatId=?').get(id),
    anchor:(id,target,pid=null) => stmt('INSERT OR REPLACE INTO chain(seatId,target,pid) VALUES (?,?,?)').run(id,target,pid),
    breakChain:id => stmt('DELETE FROM chain WHERE seatId=?').run(id),
    transaction, close:() => db.close(), seat, item,
    seats:() => stmt(seatQuery+' ORDER BY s.id').all().map(seatRow),
    nativeOwners:sessionId=>stmt(`SELECT s.id FROM seats s JOIN native_seats n ON n.seatId=s.id
      WHERE s.sessionId=? OR json_extract(n.state,'$.expected')=?`).all(sessionId,sessionId).map(r=>r.id),
    addSeat({ id, handle, hooks, native = null }, at) {
      key(id, 'seat')
      if (typeof hooks !== 'boolean' || !handle || typeof handle !== 'object') throw Error('invalid seat binding')
      const known = seat(id)
      if (known) {
        if (known.hooks !== hooks || Boolean(known.native) !== Boolean(native) || (native && (known.native.cwd !== native.cwd || known.native.room !== native.room)) || !isDeepStrictEqual(known.handle, handle)) throw Error('seat already bound')
        return known
      }
      if (stmt('SELECT handle FROM seats').all().some(r => isDeepStrictEqual(JSON.parse(r.handle), handle))) {
        throw Error('terminal already bound to another seat')
      }
      stmt("INSERT INTO seats(id,handle,hooks,state,hookState,updatedAt,stateSince) VALUES (?,?,?,'unknown','unknown',?,?)")
        .run(id, JSON.stringify(handle), Number(hooks), at, at)
      if(native)stmt('INSERT INTO native_seats VALUES (?,?)').run(id,JSON.stringify(native))
      return seat(id)
    },
    outbox:seatId => stmt('SELECT * FROM outbox WHERE seatId=? ORDER BY id').all(seatId).map(boxRow),
    enqueue(seatId, body, { origin = null, dedupeKey = null } = {}, at) {
      key(body, 'body')
      if (dedupeKey !== null) key(dedupeKey, 'dedupeKey')
      const source = JSON.stringify(origin)
      const row = stmt(`INSERT INTO outbox(seatId,body,origin,dedupeKey,status,queuedAt,updatedAt)
          VALUES (?,?,?,?,'queued',?,?) ON CONFLICT(seatId,dedupeKey) DO NOTHING RETURNING *`)
        .get(seatId, body, source, dedupeKey, at, at)
      if (row) return boxRow(row)
      const old = stmt('SELECT * FROM outbox WHERE seatId=? AND dedupeKey=?').get(seatId, dedupeKey)
      if (old.body !== body || old.origin !== source) throw Error('dedupe key conflict')
      return boxRow(old)
    },
    byKey:(seatId, key) => boxRow(stmt('SELECT * FROM outbox WHERE seatId=? AND dedupeKey=?').get(seatId, key)),
    next:seatId => boxRow(stmt("SELECT * FROM outbox WHERE seatId=? AND status='queued' ORDER BY id LIMIT 1").get(seatId)),
    active:seatId => boxRow(stmt("SELECT * FROM outbox WHERE seatId=? AND status IN ('sending','sent')").get(seatId)),
    updateSeat(id,patch) {
      const {native,...row}=patch
      if(Object.hasOwn(patch,'native') && !stmt('UPDATE native_seats SET state=? WHERE seatId=?').run(JSON.stringify(native),id).changes)
        throw Error('unknown native seat')
      return Object.keys(row).length ? update('seats',seatFields,id,row) : 1
    },
    updateItem:(id, patch) => update('outbox', boxFields, id, patch),
    cancel(id, at) {
      return Boolean(stmt("UPDATE outbox SET status='cancelled',updatedAt=? WHERE id=? AND status='queued'").run(at, id).changes)
    },
    move:(id, seatId, at) => stmt("UPDATE outbox SET seatId=?,updatedAt=? WHERE id=? AND status='queued'").run(seatId, at, id),
    recoverSending(at) {
      return transaction(() => {
        db.exec('DELETE FROM chain')
        stmt(`UPDATE seats SET fault='interrupted_send',stateSince=CASE WHEN state='stuck' THEN stateSince ELSE ? END,state='stuck',updatedAt=?
          WHERE id IN (SELECT seatId FROM outbox WHERE status='sending')`).run(at,at)
        return stmt("UPDATE outbox SET status='unknown',reason='interrupted_send',updatedAt=? WHERE status='sending'").run(at).changes
      })
    },
    ask:id => askRow(stmt('SELECT * FROM asks WHERE id=?').get(id)),
    openAsks:seatId => stmt("SELECT * FROM asks WHERE seatId=? AND state='open' ORDER BY askedAt,rowid").all(seatId).map(askRow),
    asked:(seatId, sessionId, promptId) => Boolean(stmt('SELECT 1 FROM asks WHERE seatId=? AND sessionId=? AND promptId IS ?').get(seatId, sessionId, promptId)),
    addAsk:a => stmt(`INSERT INTO asks(id,seatId,sessionId,promptId,agentId,agentType,kind,tool,input,rules,askedAt,waiting)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(a.id, a.seatId, a.sessionId, a.promptId, a.agentId, a.agentType, a.kind, a.tool,
      JSON.stringify(a.input ?? null), JSON.stringify(a.rules), a.askedAt, a.waiting),
    updateAsk(id, { waiting, state, outcome, reply }) {
      stmt(`UPDATE asks SET waiting=?,state=?,outcome=?,reply=? WHERE id=?`)
        .run(waiting, state, outcome === null ? null : JSON.stringify(outcome), reply, id)
    },
    unsaid:() => stmt('SELECT id,reply FROM asks WHERE reply IS NOT NULL').all(),
    said:id => stmt('UPDATE asks SET reply=NULL WHERE id=?').run(id),
    // A new host: the hooks that waited for the one before have left by themselves.
    recoverAsks:() => stmt('UPDATE asks SET waiting=CASE WHEN waiting=1 THEN 0 ELSE waiting END,reply=NULL').run(),
    hasFile:file => Boolean(stmt('SELECT 1 FROM events WHERE file=?').get(file)),
    seen(seatId, sessionId, name, promptId = null) {
      return Boolean(stmt('SELECT 1 FROM events WHERE seatId=? AND sessionId=? AND name=? AND promptId IS ?').get(seatId,sessionId,name,promptId))
    },
    // Whether the CLI has reported any prompt of this conversation since then.
    submitted:(seatId, sessionId, since) => Boolean(stmt("SELECT 1 FROM events WHERE seatId=? AND sessionId=? AND name='UserPromptSubmit' AND at>?").get(seatId, sessionId, since)),
    record(file, { seat:seatId, at, event:e }, disposition) {
      stmt('INSERT INTO events(file,seatId,at,sessionId,promptId,name,disposition,payload) VALUES (?,?,?,?,?,?,?,?)')
        .run(file, seatId, at, typeof e.session_id === 'string' ? e.session_id : null,
          typeof e.prompt_id === 'string' ? e.prompt_id : null, e.hook_event_name, disposition, JSON.stringify(storedHook(e)))
    },
    eventsAfter:(seatId, after, limit) => stmt('SELECT id,at,sessionId,promptId,name,disposition,payload FROM events WHERE seatId=? AND id>? ORDER BY id LIMIT ?')
      .all(seatId, after, limit).map(row => ({ ...row, payload:JSON.parse(row.payload) })),
    events:seatId => stmt('SELECT * FROM events WHERE seatId=? ORDER BY id').all(seatId)
      .map(row => ({ ...row, payload:JSON.parse(row.payload) }))
  }
}
