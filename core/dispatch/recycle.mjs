import { execFile } from 'node:child_process'
import { chmodSync,lstatSync,mkdirSync,readdirSync,readFileSync,renameSync,rmSync,statSync,writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename,join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { refusal } from '../refusals.mjs'
import { privateDir } from '../host-store.mjs'
import { directory,forgetWriter } from './workspace.mjs'

export const KEEP_DAYS=7, KEEP=KEEP_DAYS*86400000
const RECORD='item.json', MODULES='modules', AGAIN=3600000
const run=promisify(execFile)
const there=p=>!!lstatSync(p,{throwIfNoEntry:false})

// Where working copies go instead of being deleted. No look into a folder can prove that
// nothing in it matters, so the folder is renamed, whole and in one step, and every file is
// still in it: those Git does not report and those written a moment ago. Each item is
//   ID/item.json   where it came from and when, written before the folder moves
//   ID/NAME        the folder
//   ID/modules     what Git kept of its submodules, commits included, if there was any
// `rename` is for tests: a second file system is not at hand there.
export function openRecycle(dir,{clock=Date.now,changed=()=>{},rename=renameSync}={}) {
  privateDir(dir)
  const sizes=new Map(), going=new Map(), rest=new Map() // id -> bytes, deletion under way, time of the next try
  let measuring=Promise.resolve(), closed=false
  const boxOf=id=>join(dir,id)
  function save(id,item) {
    const file=join(boxOf(id),RECORD)
    writeFileSync(file+'.next',JSON.stringify(item)+'\n',{mode:0o600,flush:true});renameSync(file+'.next',file)
  }
  // A folder without a readable record was not made here. It is neither listed nor deleted.
  function items() {
    const all=[];if(!there(dir)) return all
    for(const e of readdirSync(dir,{withFileTypes:true})) if(e.isDirectory()) try {
      const item=JSON.parse(readFileSync(join(boxOf(e.name),RECORD),'utf8'))
      if(Number.isSafeInteger(item.at) && basename(item.name)===item.name) all.push({...item,id:e.name})
    } catch {}
    return all.sort((a,b)=>b.at-a.at || (a.id<b.id ? 1 : -1))
  }
  function forget(id,item) {
    forgetWriter(item.repo,item.from,join(boxOf(id),MODULES),rename)
    const {repo,...done}=item
    try {save(id,done)} catch {} // Git is done with it; sweep() finds nothing left to do and writes this again
  }
  const held=id=>readdirSync(boxOf(id)).filter(n=>!n.startsWith(RECORD))
  // Moves the folder of `tree` here and ends its registration in Git. All or nothing: when
  // a step fails the folder is back in its place and the reason is thrown.
  function take(tree,source) {
    const from=directory(tree.cwd), name=basename(from), mode=lstatSync(from).mode & 0o777
    const id=new Date(clock()).toISOString().replace(/\D/g,'').slice(0,14)+'-'+randomBytes(4).toString('hex')
    const box=boxOf(id), to=join(box,name)
    // `repo` stays in the record until Git has forgotten the folder.
    const item={...source,role:tree.role,from,name,at:clock(),...(tree.role==='dev' ? {branch:tree.branch,repo:tree.repo} : {})}
    privateDir(dir);mkdirSync(box,{mode:0o700})
    try {
      save(id,item)
      chmodSync(from,mode | 0o700) // a read-only folder cannot change its parent
      rename(from,to)
      if(item.repo) forget(id,item)
    } catch(e) {
      if(there(to)) try {rename(to,from)} catch {changed();return id} // its place is taken: it is safe here, and sweep() goes on
      try {chmodSync(from,mode)} catch {}
      if(!held(id).length) rmSync(box,{recursive:true,force:true}) // the record alone
      if(e.code==='EXDEV') throw refusal(409,'recycle_elsewhere','the recycle area is on another disk than the working copy, so it cannot be moved there',{path:from,to:dir})
      throw e
    }
    return id
  }
  // Its record goes last, so a deletion that was cut short is still listed and goes on.
  function remove(id) {
    if(!going.has(id)) going.set(id,(async()=>{
      const all=async()=>{for(const n of held(id)) await rm(join(boxOf(id),n),{recursive:true,force:true})}
      try {await all()} catch { // the folders of a review copy are read-only
        await run('/bin/chmod',['-R','u+rwx',boxOf(id)]).catch(()=>{});await all()
      }
      await rm(boxOf(id),{recursive:true,force:true});sizes.delete(id);rest.delete(id)
    })().finally(()=>{going.delete(id);changed()}))
    return going.get(id)
  }
  // What `du` counts: the space on the disk. Asked once for each item, and not waited for.
  function size(id) {
    if(!sizes.has(id)) {
      sizes.set(id,null)
      measuring=measuring.then(async()=>{
        if(closed || !sizes.has(id)) return
        const {stdout}=await run('/usr/bin/du',['-sk',boxOf(id)],{maxBuffer:1<<20}).catch(e=>e) // it may not read all, and says what it could
        const n=/^(\d+)\s/.exec(stdout ?? '');if(n && sizes.has(id)) {sizes.set(id,Number(n[1])*1024);changed()}
      })
    }
    return sizes.get(id)
  }
  return {dir,take,
    // `path` is where the folder is now.
    list:()=>items().map(({repo,name,...item})=>{
      const path=join(boxOf(item.id),name)
      return {...item,until:item.at+KEEP,bytes:size(item.id),path:there(path) ? path : boxOf(item.id)}
    }),
    other:path=>statSync(path).dev!==statSync(dir).dev,
    // Deletes the named items and says which could not go. One that is gone already is no error.
    async empty(ids) {
      const known=new Set(items().map(i=>i.id)), left=[]
      for(const id of ids) if(known.has(id)) await remove(id).catch(e=>left.push({id,why:e.message}))
      return left
    },
    // Looked at every few seconds. Only starts what is due.
    sweep() {
      const now=clock()
      for(const {id,...item} of items()) {
        if(going.has(id) || rest.get(id)>now) continue
        // An empty item: the owner took the folder back, or it never came.
        const due=now-item.at>=KEEP || !held(id).length
        if(due) {remove(id).catch(()=>rest.set(id,now+AGAIN));continue}
        if(item.repo && !there(item.from)) try {forget(id,item)} catch {rest.set(id,now+AGAIN)}
      }
    },
    close() {closed=true;return Promise.allSettled([measuring,...going.values()])}}
}
