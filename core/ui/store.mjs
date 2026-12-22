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
    CREATE TABLE IF NOT EXISTS writes(id TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL);`)
  const sql=Object.fromEntries(Object.entries({
    putTask:'INSERT INTO tasks VALUES (?,?,?) ON CONFLICT(task) DO NOTHING',
    task:'SELECT title,acceptance FROM tasks WHERE task=?',
    putSaid:'INSERT INTO said VALUES (?,?) ON CONFLICT(id) DO NOTHING',
    said:'SELECT seat FROM said WHERE id=?',
    putTime:'INSERT INTO times VALUES (?,?) ON CONFLICT(id) DO NOTHING',
    time:'SELECT at FROM times WHERE id=?',
    putSetting:'INSERT INTO settings VALUES (?,?) ON CONFLICT(name) DO UPDATE SET value=excluded.value',
    setting:'SELECT value FROM settings WHERE name=?',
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
    putWrite:(id,digest,result)=>{sql.putWrite.run(id,digest,JSON.stringify(result))},
    write(id) {const w=sql.write.get(id);return w ? {digest:w.digest,result:JSON.parse(w.result)} : null},
    close:()=>db.close()
  }
}
