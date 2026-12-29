import { join } from 'node:path'
import { privateDB } from '../host-store.mjs'

// What the interface needs and the ledger does not hold: titles, addressees,
// arrival times and the first result of each write. No credential is stored.
export function openRecords(dir) {
  const db=privateDB(join(dir,'app.sqlite'))
  db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS tasks(task TEXT PRIMARY KEY, title TEXT NOT NULL, acceptance TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS said(id TEXT PRIMARY KEY, seat TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS times(id TEXT PRIMARY KEY, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS settings(name TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS handover(ref TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS start_failures(ref TEXT PRIMARY KEY, code TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS outbox(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
      task TEXT NOT NULL, ref TEXT NOT NULL, state TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS writes(id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS check_runs(seq INTEGER PRIMARY KEY, task TEXT NOT NULL, candidate TEXT NOT NULL,
      event TEXT NOT NULL UNIQUE, request TEXT UNIQUE, digest TEXT);
    CREATE INDEX IF NOT EXISTS runs_by_candidate ON check_runs(candidate,seq DESC);
    UPDATE outbox SET state='unknown' WHERE state='sending';`) // the last run stopped while typing
  const sql=Object.fromEntries(Object.entries({
    putTask:'INSERT INTO tasks VALUES (?,?,?) ON CONFLICT(task) DO NOTHING',
    task:'SELECT title,acceptance FROM tasks WHERE task=?',
    putSaid:'INSERT INTO said VALUES (?,?) ON CONFLICT(id) DO NOTHING',
    said:'SELECT seat FROM said WHERE id=?',
    putTime:'INSERT INTO times VALUES (?,?) ON CONFLICT(id) DO NOTHING',
    time:'SELECT at FROM times WHERE id=?',
    putSetting:'INSERT INTO settings VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value',
    setting:'SELECT value FROM settings WHERE name=?',
    putHandover:'INSERT INTO handover VALUES (?) ON CONFLICT(ref) DO NOTHING',
    handover:'SELECT 1 FROM handover WHERE ref=?',
    handovers:'SELECT ref FROM handover',
    endHandover:'DELETE FROM handover WHERE ref=?',
    startFailure:'SELECT code FROM start_failures WHERE ref=?',
    putStartFailure:'INSERT INTO start_failures VALUES (?,?) ON CONFLICT(ref) DO UPDATE SET code=excluded.code',
    putOut:"INSERT INTO outbox(id,task,ref,state) VALUES (?,?,?,'queued') ON CONFLICT(id) DO NOTHING",
    out:'SELECT state FROM outbox WHERE id=?',
    nextOut:"SELECT id,task FROM outbox WHERE ref=? AND state='queued' ORDER BY seq LIMIT 1",
    waiting:"SELECT DISTINCT ref FROM outbox WHERE state='queued'",
    setOut:'UPDATE outbox SET state=? WHERE id=?',
    dropOut:"UPDATE outbox SET state='none' WHERE ref=? AND state='queued'",
    putCheckRun:'INSERT INTO check_runs(task,candidate,event,request,digest) VALUES (?,?,?,?,?)',
    latestRun:'SELECT event FROM check_runs WHERE candidate=? ORDER BY seq DESC LIMIT 1',
    requestedRun:'SELECT task,candidate,event,digest FROM check_runs WHERE request=?',
    putWrite:'INSERT INTO writes VALUES (?,?,?)',
    write:'SELECT digest,result FROM writes WHERE id=?'
  }).map(([k,s])=>[k,db.prepare(s)]))
  return {
    putTask:(task,title,acceptance)=>{sql.putTask.run(task,title,acceptance)},
    task:task=>sql.task.get(task)??null,
    putSaid:(id,seat)=>{sql.putSaid.run(id,seat)},
    said:id=>sql.said.get(id)?.seat??null,
    putTime:(id,at)=>{sql.putTime.run(id,at)},
    time:id=>sql.time.get(id)?.at??null,
    putSetting:(name,value)=>{sql.putSetting.run(name,value)},
    setting:name=>sql.setting.get(name)?.value??null,
    // A dispatch whose packet the host still has to hand over by itself.
    putHandover:ref=>{sql.putHandover.run(ref)},
    handover:ref=>!!sql.handover.get(ref),
    handovers:()=>sql.handovers.all().map(r=>r.ref),
    endHandover:ref=>{sql.endHandover.run(ref)},
    startFailure:ref=>sql.startFailure.get(ref)?.code??null,
    putStartFailure:(ref,code)=>{sql.putStartFailure.run(ref,code)},
    // The owner's words on their way into a terminal: queued, sending, sent, unknown, none.
    putOut:(id,task,ref)=>{sql.putOut.run(id,task,ref)},
    out:id=>sql.out.get(id)?.state??null,
    nextOut:ref=>sql.nextOut.get(ref)??null,
    waiting:()=>sql.waiting.all().map(r=>r.ref),
    setOut:(id,state)=>{sql.setOut.run(state,id)},
    dropOut:ref=>sql.dropOut.run(ref).changes>0,
    putCheckRun:({task,candidate,event,request=null,digest=null})=>{sql.putCheckRun.run(task,candidate,event,request,digest)},
    latestRun:candidate=>sql.latestRun.get(candidate)?.event??null,
    requestedRun:request=>sql.requestedRun.get(request)??null,
    putWrite:(id,digest,result)=>{sql.putWrite.run(id,digest,JSON.stringify(result))},
    write(id) {const w=sql.write.get(id);return w ? {digest:w.digest,result:JSON.parse(w.result)} : null},
    close:()=>db.close()
  }
}
