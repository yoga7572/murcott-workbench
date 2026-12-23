import { execFile } from 'node:child_process'
import { chmodSync,lstatSync,mkdirSync,readdirSync,readFileSync,renameSync,rmSync,statSync,writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { basename,dirname,join } from 'node:path'
import { createHash,randomBytes } from 'node:crypto'
import { promisify } from 'node:util'
import { refusal } from '../refusals.mjs'
import { privateDir } from '../host-store.mjs'
import { branchTip,directory,folderId,sameId,stableId,forgetWriter,movedWriter,pinHistory } from './workspace.mjs'

export const KEEP_DAYS=7, KEEP=KEEP_DAYS*86400000
export const LEGACY=Object.freeze({code:'legacy_unmanaged',reason:'Left by an older version; not automatically deleted.'})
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
  if(lstatSync(dir,{throwIfNoEntry:false})?.isSymbolicLink())
    throw Error(dir+' is a symbolic link; move the link aside and create a private directory here (mode 700)')
  privateDir(dir)
  const registry=dir+'.records'
  privateDir(registry)
  // Bind both directories for this host lifetime. Only an exclusive mkdir can
  // establish a new binding; never adopt an already present replacement.
  const parent=dirname(dir), parentId=folderId(parent)
  const bound=new Map([dir,registry].map(p=>[p,folderId(p)]))
  let older=null
  function ensure(p) {
    if(folderId(parent)!==parentId) throw Error('recycle parent changed: '+parent)
    if(!there(p)) {
      mkdirSync(p,{mode:0o700});bound.set(p,folderId(p))
      if(p===registry) older=null
    }
    if(folderId(p)!==bound.get(p)) throw Error('recycle directory changed: '+p)
  }
  const safeRoot=()=>{try {ensure(dir);ensure(registry);return true} catch {return false}}
  // Reading a past release needs the registry alone, so a replaced recycle folder does not hide it.
  const readable=()=>{try {ensure(registry);return true} catch {return false}}
  const receipt=id=>join(registry,createHash('sha256').update(id).digest('hex'))
  const read=id=>{
    ensure(registry)
    const file=receipt(id), s=lstatSync(file,{throwIfNoEntry:false})
    if(!s) return null
    if(!s.isFile()) throw Error('invalid recycle receipt: '+file)
    return JSON.parse(readFileSync(file,'utf8'))
  }
  const write=(id,row)=>{
    ensure(registry)
    const p=receipt(id), tmp=p+'.'+randomBytes(12).toString('hex')
    writeFileSync(tmp,JSON.stringify(row),{flag:'wx',mode:0o600,flush:true});renameSync(tmp,p)
  }
  const copyKey=(tree,id=stableId(tree.identity)??tree.identity??null)=>'copy:'+JSON.stringify([tree.repo,tree.cwd,tree.branch,id])
  function releasedCopy(tree) {
    if(!readable()) return false
    const key=copyKey(tree), raw=copyKey(tree,tree.identity??null)
    if(read(key) || (key!==raw && read(raw))) return true
    if(tree.role!=='dev' || !stableId(tree.identity)) return false
    // Old filenames are one-way hashes. The durable box receipt retains the
    // original copy key even after empty; require its separate completion receipt.
    if(!older) {
      older=new Map()
      for(const e of readdirSync(registry,{withFileTypes:true})) if(e.isFile() && /^[a-f0-9]{64}$/.test(e.name)) try {
        const row=JSON.parse(readFileSync(join(registry,e.name),'utf8')), k=row?.item?.copyKey
        if(typeof k!=='string' || !k.startsWith('copy:')) continue
        const [repo,cwd,branch,id]=JSON.parse(k.slice(5)), done=read(k)
        if(!stableId(id) || !done?.id || receipt('box:'+done.id)!==join(registry,e.name)) continue
        older.set(copyKey({repo,cwd,branch,identity:id}),k)
      } catch {} // An unrelated damaged receipt is not evidence for any copy.
    }
    return older.has(key) && !!read(older.get(key))
  }
  const released=(tree,ref,commit=null)=>!!ref && readable() && !!read('ref:'+ref)?.some(r=>(commit===null || commit===r.commit) &&
    r.cwd===tree.cwd && r.role===tree.role && r.branch===tree.branch && (r.identity==null && tree.identity==null || sameId(r.identity,tree.identity)))
  function finish(id,item) {
    if(!item.ref) return
    const key='ref:'+item.ref, old=read(key)??[]
    if(!old.some(r=>r.id===id)) write(key,[...old,{id,cwd:item.from,role:item.role,branch:item.branch??null,identity:item.identity??null,commit:item.commit??null}])
    if(item.role==='dev') {write(item.copyKey,{id});older=null}
  }
  const sizes=new Map(), going=new Map(), rest=new Map() // id -> bytes, deletion under way, time of the next try
  let measuring=Promise.resolve(), closed=false
  const boxOf=id=>join(dir,id)
  function save(id,item) {
    const file=join(boxOf(id),RECORD)
    writeFileSync(file+'.next',JSON.stringify(item)+'\n',{mode:0o600,flush:true});renameSync(file+'.next',file)
  }
  // A folder without a readable record was not made here. It is neither listed nor deleted.
  function items() {
    const all=[];if(!safeRoot()) return all
    for(const e of readdirSync(dir,{withFileTypes:true})) if(e.isDirectory()) try {
      const row=read('box:'+e.name)
      if(row && sameId(row.box,folderId(boxOf(e.name)))) all.push({...row.item,id:e.name})
    } catch {}
    return all.sort((a,b)=>b.at-a.at || (a.id<b.id ? 1 : -1))
  }
  function forget(id,item) {
    const key='box:'+id, row=read(key)
    forgetWriter(item.repo,item.from,join(boxOf(id),MODULES),rename,modules=>{
      const dir=join(dirname(dirname(dirname(modules))),'murcott-recovered',id)
      privateDir(dirname(dir));privateDir(dir)
      item.modules=join(dir,MODULES)
      write(key,{...row,item});save(id,item)
      return item.modules
    })
    const {repo,...done}=item
    // Once Git has forgotten the checkout, never roll the folder back alone.
    try {finish(id,done);save(id,done);write(key,{...row,item:done})} catch {changed()}
  }
  const held=id=>readdirSync(boxOf(id)).filter(n=>!n.startsWith(RECORD))
  // Moves the folder of `tree` here and ends its registration in Git. All or nothing: when
  // a step fails the folder is back in its place and the reason is thrown.
  function take(tree,source) {
    const from=directory(tree.cwd), name=basename(from), mode=lstatSync(from).mode & 0o777
    const id=new Date(clock()).toISOString().replace(/\D/g,'').slice(0,14)+'-'+randomBytes(4).toString('hex')
    const box=boxOf(id), to=join(box,name)
    // `repo` stays in the record until Git has forgotten the folder.
    const item={...source,...(tree.identity ? {identity:tree.identity} : {}),role:tree.role,from,name,at:clock(),...(tree.role==='dev' ? {branch:tree.branch,repo:tree.repo,commit:branchTip(tree),copyKey:copyKey(tree)} : {})}
    if(!safeRoot()) throw Error('recycle directory changed: '+dir)
    mkdirSync(box,{mode:0o700})
    try {
      save(id,item);write('box:'+id,{box:folderId(box),item})
      if(item.repo) pinHistory(tree,id)
      chmodSync(from,mode | 0o700) // a read-only folder cannot change its parent
      rename(from,to)
      if(item.repo) forget(id,item);else finish(id,item)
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
    const row=read('box:'+id), matches=()=>row && safeRoot() && there(boxOf(id)) && sameId(folderId(boxOf(id)),row.box) && read('box:'+id)?.box===row.box
    if(!going.has(id)) going.set(id,(async()=>{
      if(!matches()) return
      const all=async()=>{for(const n of held(id)) {
        if(!matches()) throw Error('recycle item changed')
        await rm(join(boxOf(id),n),{recursive:true,force:true})
      }}
      try {await all()} catch { // the folders of a review copy are read-only
        if(!matches()) return
        await run('/bin/chmod',['-R','u+rwx',boxOf(id)]).catch(()=>{});await all()
      }
      if(!matches()) return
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
  function legacyRows() {
    const out=[];if(!safeRoot()) return out
    for(const e of readdirSync(dir,{withFileTypes:true})) if(e.isDirectory()) try {
      if(read('box:'+e.name)) continue
      const box=boxOf(e.name), file=join(box,RECORD)
      if(!lstatSync(file).isFile()) continue
      const item=JSON.parse(readFileSync(file,'utf8')), {name,role,from,task}=item
      if(!['dev','review'].includes(role) || !name || basename(name)!==name || ['.','..'].includes(name)) continue
      const path=join(box,name)
      if(lstatSync(path).isDirectory()) out.push({entry:{id:e.name,role,path,...LEGACY,
        ...(typeof from==='string' && from ? {from} : {}),...(typeof task==='string' && task ? {task} : {})},item})
    } catch {}
    return out
  }
  const legacy=()=>legacyRows().map(r=>r.entry).sort((a,b)=>a.id.localeCompare(b.id))
  // Unregistered boxes can explain a skip, never authorize a check or a removal.
  const releasedByOlder=(tree,ref)=>tree.role==='dev' && legacyRows().some(({item:i})=>
    i.role==='dev' && !Object.hasOwn(i,'repo') && !Object.hasOwn(i,'copyKey') && i.ref===ref && i.from===tree.cwd &&
    i.branch===tree.branch && i.name===basename(tree.cwd))
  return {dir,take,released,releasedCopy,legacy,releasedByOlder,
    // `path` is where the folder is now.
    list:()=>items().map(({repo,name,...item})=>{
      const path=join(boxOf(item.id),name)
      const modules=item.modules??join(boxOf(item.id),MODULES)
      return {...item,modules:there(modules) ? modules : null,until:item.at+KEEP,bytes:size(item.id),path:there(path) ? path : boxOf(item.id)}
    }),
    other:path=>{ensure(dir);return statSync(path).dev!==statSync(dir).dev},
    // Deletes the named items and says which could not go. One that is gone already is no error.
    async empty(ids) {
      if(!safeRoot()) return [...new Set(ids)].map(id=>({id,why:'recycle directory changed'}))
      const known=new Set(items().map(i=>i.id)), left=[]
      for(const id of new Set(ids)) if(known.has(id)) try {
        const box=boxOf(id), key='box:'+id
        if(!safeRoot()) throw Error('recycle directory changed')
        if(!there(box)) continue
        const row=read(key)
        if(!row?.item || !sameId(folderId(box),row.box)) throw Error('recycle item identity changed')
        if(row.item.repo) {
          const item=row.item
          if(!movedWriter(item.repo,item.from,join(box,item.name)))
            throw Error('cannot verify the pending worktree registration')
          forget(id,item)
          // Git may be done even though writing the completed record failed.
          const done=read(key)
          if(!safeRoot() || !done?.item || done.box!==row.box || !sameId(folderId(box),row.box) || done.item.repo)
            throw Error('the completed release was not confirmed')
        }
        await remove(id)
        if(there(box)) throw Error('recycle item was not removed')
      } catch(e) {left.push({id,why:e.message})}
      return left
    },
    // Looked at every few seconds. Only starts what is due.
    sweep() {
      if(!safeRoot()) return
      const now=clock()
      // Legacy interrupted moves: finish only a verified Git registration. Never
      // enroll the directory for listing, expiry or recursive deletion on this evidence.
      for(const e of readdirSync(dir,{withFileTypes:true})) if(e.isDirectory() && !read('box:'+e.name)) try {
        const box=boxOf(e.name), file=join(box,RECORD)
        if(!lstatSync(file).isFile()) continue
        const i=JSON.parse(readFileSync(file,'utf8'))
        if(i.role==='dev' && basename(i.from)===i.name && !['.','..'].includes(i.name) &&
          movedWriter(i.repo,i.from,join(box,i.name))) forgetWriter(i.repo,i.from,join(box,MODULES),rename)
      } catch {}
      for(const {id,...item} of items()) {
        if(going.has(id) || rest.get(id)>now) continue
        // An empty item: the owner took the folder back, or it never came.
        if(item.repo && held(id).length) {
          if(!there(item.from)) try {forget(id,item)} catch {rest.set(id,now+AGAIN)}
          continue
        }
        const due=now-item.at>=KEEP || !held(id).length
        if(due) {remove(id).catch(()=>rest.set(id,now+AGAIN));continue}
      }
    },
    close() {closed=true;return Promise.allSettled([measuring,...going.values()])}}
}
