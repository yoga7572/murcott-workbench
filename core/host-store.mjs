import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, lstatSync, realpathSync, readdirSync, writeFileSync,
  renameSync, chmodSync, unlinkSync, openSync, closeSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { init, ledgerFor } from './ledger.mjs'
import { ident, verifyDevice } from './ledger-auth.mjs'
import { quoted } from './refusals.mjs'

export const secret = () => randomBytes(32).toString('base64url')
export const hash = s => createHash('sha256').update(s).digest('hex')
// `code` is for refusals the page can meet; see refusals.mjs.
export function check(ok, status=400, message='invalid request', code) {
  if (!ok) throw Object.assign(Error(message), {status, ...(code ? {code} : {})})
}
export const keyOK = s => ident(s) && s!=='.' && s!=='..'
export const object = x => x!==null && typeof x==='object' && !Array.isArray(x)
export function keys(o, allowed) {
  return object(o) && Object.keys(o).every(k => allowed.includes(k))
}

export function privateDir(path) {
  mkdirSync(path, {recursive:true,mode:0o700})
  const s=lstatSync(path)
  check(s.isDirectory() && s.uid===process.getuid() && !(s.mode & 0o077),
    500,'private directory required: '+path+(s.isDirectory() && s.uid===process.getuid() ? '; run: chmod 700 '+quoted(path) : ''))
}
// Durable lock FILE; SQLite's exclusive OS lock goes away on process death.
// Never unlink or replace this file, even on orderly shutdown.
export function privateDB(path) {
  try { closeSync(openSync(path,'wx',0o600)) }
  catch(e) { if(e.code!=='EEXIST') throw e }
  const f=lstatSync(path)
  check(f.isFile() && f.uid===process.getuid() && !(f.mode & 0o077),500,'invalid private host database')
  return new DatabaseSync(path)
}
function lease(root) {
  check(typeof root==='string' && root.length>0)
  root=resolve(root)
  privateDir(root)
  root=realpathSync(root)
  const host=join(root,'host'), projects=join(root,'projects')
  for(const dir of [host,projects]) privateDir(dir)
  const lock=privateDB(join(host,'lease.sqlite'))
  try { lock.exec('PRAGMA busy_timeout=0; BEGIN EXCLUSIVE') }
  catch { lock.close(); throw Error('data directory already locked') }
  return {root,host,projects,lock}
}
export function initProject(root,id,owner) {
  check(keyOK(id) && ident(owner))
  const l=lease(root)
  try { init(join(l.projects,id),id,owner) } finally { l.lock.close() }
}
// ownerFiles:false keeps the owner out of the bearer table and off the disk. The
// embedding process then acts as the owner through engine.local only.
// empty:true starts with no project; add(id,owner) takes one in, now or while the host runs.
export function openStore(root,{ownerFiles=true,empty=false}={}) {
  const l=lease(root), projects=new Map(), owners=new Map(), files=[]
  let db
  function close() {
    try {
      for(const path of files) { try { unlinkSync(path) } catch {} }
      db?.close()
    } finally { l.lock.close() }
  }
  try {
    db=privateDB(join(l.host,'n3.sqlite'))
    db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL')
    const fmt=db.prepare('PRAGMA user_version').get().user_version
    if(fmt===0) db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE wakes(p TEXT, task TEXT, k TEXT, seat TEXT, ref TEXT, job TEXT, spec TEXT,
        digest TEXT NOT NULL UNIQUE, expires INTEGER, status TEXT, bytes INTEGER,
        PRIMARY KEY(p,task,k,ref,seat));
      CREATE TABLE denials(p TEXT,task TEXT,actor TEXT);
      PRAGMA user_version=1; COMMIT`)
    else check(fmt===1,500,'unsupported host store')
    // Additive host-v1 extension. The N2 wire/body for say is unchanged.
    db.exec(`CREATE TABLE IF NOT EXISTS assigned_speech(
      p TEXT NOT NULL, id TEXT NOT NULL, task TEXT NOT NULL, actor TEXT NOT NULL,
      line TEXT NOT NULL, job TEXT NOT NULL, rev INTEGER NOT NULL, gen INTEGER NOT NULL,
      digest TEXT NOT NULL, PRIMARY KEY(p,id));
      CREATE INDEX IF NOT EXISTS assigned_speech_task ON assigned_speech(p,task);`)
    // 'sending' survives a crash as uncertain. Never re-send it automatically.
    db.exec("UPDATE wakes SET status='unknown' WHERE status='sending'")
    const load=id=>{
      const dir=join(l.projects,id)
      const f=join(dir,'ledger.sqlite')
      check(lstatSync(f).isFile(),500,'ledger must be a regular file')
      const raw=new DatabaseSync(f,{readOnly:true})
      let meta,tasks
      try {
        meta=raw.prepare('SELECT project,owner FROM meta').get()
        tasks=raw.prepare("SELECT DISTINCT json_extract(body,'$.task') AS task FROM events").all().map(x=>x.task)
      } finally { raw.close() }
      check(meta?.project===id && ident(meta.owner),500,'project identity mismatch')
      const api=ledgerFor(id,verifyDevice), p={id,dir,owner:meta.owner,api,tasks:new Set(tasks),cache:new Map()}
      api.show(dir,tasks[0]??'bootstrap',p.owner) // validate actual N2 file before publishing a session
      projects.set(id,p)
      if(!ownerFiles) return
      const token=secret(), path=join(l.host,'owner-'+id+'.token'), tmp=path+'.'+secret()
      writeFileSync(tmp,token+'\n',{mode:0o600,flag:'wx'})
      renameSync(tmp,path); files.push(path)
      owners.set(hash(token),{k:'owner',p:id,actor:p.owner})
    }
    if(!empty) for(const entry of readdirSync(l.projects,{withFileTypes:true})) {
      check(entry.isDirectory() && keyOK(entry.name),500,'invalid project directory')
      load(entry.name)
    }
    const add=(id,owner)=>{
      check(keyOK(id) && ident(owner))
      if(projects.has(id)) return
      if(!lstatSync(join(l.projects,id),{throwIfNoEntry:false})) init(join(l.projects,id),id,owner)
      load(id)
    }
    check(empty || projects.size>0,500,'initialize a project first')
    for(const name of ['n3.sqlite','lease.sqlite']) chmodSync(join(l.host,name),0o600)
    return {...l,db,projects,owners,add,close}
  } catch(e) { close(); throw e }
}
