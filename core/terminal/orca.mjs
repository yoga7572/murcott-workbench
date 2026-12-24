// Local Orca CLI backend. Only the configured profile and Murcott-labelled terminals.
import { execFile } from 'node:child_process'
import { closeSync,lstatSync,mkdirSync,openSync,readdirSync,realpathSync,unlinkSync,writeFileSync } from 'node:fs'
import { isAbsolute,join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const labelOf=t=>typeof t?.title==='string' ? t.title.match(/ ([0-9a-f-]{36})$/)?.[1] : null
const validLabel=s=>typeof s==='string' && uuid.test(s)
const word=s=>typeof s==='string' && s.length>0 && !s.includes('\0')
const quote=s=>"'"+s.replaceAll("'","'\\''")+"'"
const need=(yes,message)=>{if(!yes)throw Error(message)}
const unsent=e=>Object.assign(e,{notSent:true})
const none=()=>({alive:null,exit:null,foreground:null,idle:null,turn:null,status:null})
const local=t=>t?.executionHostId==='local'
const object=v=>v!==null && typeof v==='object' && !Array.isArray(v)
const dir=p=>{need(word(p) && isAbsolute(p),'absolute Orca directory required');const r=realpathSync(p);need(lstatSync(r).isDirectory(),'Orca directory required');return r}

export function open({userData,home,bin='orca',spool=join(userData,'murcott-launch'),timeoutMs=30000,runFile=execFile}) {
  userData=dir(userData);home=dir(home)
  need(bin==='orca' || word(bin) && isAbsolute(bin),'invalid Orca executable')
  need(isAbsolute(spool) && Number.isSafeInteger(timeoutMs) && timeoutMs>0,'invalid Orca options')
  mkdirSync(spool,{recursive:true,mode:0o700})
  spool=dir(spool)
  const st=lstatSync(spool)
  need(st.uid===process.getuid() && !(st.mode&0o077),'private Orca launcher directory required')

  function cli(...args) {
    return new Promise((yes,no)=>{
      let spawned=false
      try {
        const child=runFile(bin,[...args,'--json'],{shell:false,timeout:timeoutMs,maxBuffer:8<<20,
          env:{PATH:process.env.PATH??'/usr/bin:/bin',HOME:join(userData,'home'),ORCA_USER_DATA_PATH:userData}},
        (err,out)=>{
          let row
          try {row=JSON.parse(out)} catch {}
          // A timeout, signal or malformed reply after spawn proves nothing about effects.
          if(err && (!Number.isInteger(err.code) || err.killed || err.signal)) {
            const e=Error('Orca CLI did not complete')
            return no(!spawned && ['ENOENT','EACCES','ENOTDIR','EAGAIN','EMFILE','ENFILE','ENOMEM'].includes(err.code) ? unsent(e) : e)
          }
          if(!err && row?.ok===true && object(row.result)) {
            return yes({result:row.result,runtime:row._meta?.runtimeId??null})
          }
          if(err && row?.ok===false && typeof row.error?.code==='string') {
            const e=Object.assign(Error(row.error.code),{code:row.error.code})
            const noEffect=row.error.data?.effectsApplied===false ||
              row.error.data?.effectsApplied!==true && row.error.code==='runtime_unavailable' && row.error.message===
                'Orca could not verify prompt-delivery support, so no input was sent. Wait for the execution host to become reachable and retry.'
            return no(noEffect ? unsent(e) : e)
          }
          no(Error('invalid Orca acknowledgment'))
        })
        child.once('spawn',()=>{spawned=true})
      } catch {no(unsent(Error('Orca CLI could not be started')))}
    })
  }

  // Never infer absence from an unavailable or truncated runtime listing.
  // Leave fresh launchers alone, even when there is no terminal yet: another
  // create might still be discovering the worktree or waiting for an ACK.
  async function cleanLaunchers() {
    const cutoff=Date.now()-24*60*60*1000
    const privateOld=s=>s.isFile() && s.uid===process.getuid() && s.nlink===1 &&
      (s.mode&0o777)===0o600 && s.mtimeMs<cutoff
    const candidates=[]
    for(const name of readdirSync(spool)) {
      if(!name.endsWith('.sh') || !validLabel(name.slice(0,-3)))continue
      const path=join(spool,name)
      try {const s=lstatSync(path);if(privateOld(s))candidates.push({path,label:name.slice(0,-3),s})}
      catch {} // gone or unreadable: leave it
    }
    if(!candidates.length)return
    let result,runtime
    try {({result,runtime}=await cli('terminal','list','--limit','200'))} catch {return}
    if(!word(runtime) || !Array.isArray(result.terminals) || result.truncated!==false ||
      !result.hostScope?.hostIds?.includes('local') || result.hostScope.omittedHostIds?.length!==0)return
    // Retain even disconnected entries whose launcher name is still referenced.
    const labels=new Set(result.terminals.map(labelOf))
    for(const {path,label,s} of candidates) {
      if(labels.has(label))continue
      try {
        const now=lstatSync(path)
        if(privateOld(now) && now.dev===s.dev && now.ino===s.ino &&
          now.mtimeMs===s.mtimeMs && now.ctimeMs===s.ctimeMs)unlinkSync(path)
      } catch {} // One leftover that cannot be removed must not keep every terminal from working.
    }
  }
  const ready=cleanLaunchers()
  // Mark handled until the first operation awaits the initialization result.
  ready.catch(()=>{})

  function handle(t,runtime) {
    need(local(t) && word(runtime) && word(t.handle) && word(t.incarnationId) && validLabel(labelOf(t)),
      'invalid Orca terminal identity')
    return {address:t.handle,label:labelOf(t),incarnation:t.incarnationId,runtime}
  }
  function same(t,runtime,h) {
    return local(t) && word(h.runtime) && word(h.incarnation) && runtime===h.runtime &&
      t.handle===h.address && t.incarnationId===h.incarnation && labelOf(t)===h.label
  }
  async function show(h) {
    const {result,runtime}=await cli('terminal','show','--terminal',h.address)
    need(object(result.terminal),'invalid Orca terminal')
    return same(result.terminal,runtime,h) ? result.terminal : null
  }
  async function inspect(h) {
      await ready
    let t
    try {t=await show(h)} catch(e) {return e.code==='terminal_handle_stale' ? {...none(),alive:false} : none()}
    if(!t || t.connected===false) return {...none(),alive:false,
      exit:t?.exitCause?.kind==='exited' && Number.isSafeInteger(t.exitCause.exitCode) ? t.exitCause.exitCode : null}
    if(t.connected!==true)return none()
    const f={...none(),alive:true}
    if(t.agentWait!=null)return f // The unrecorded wait payload cannot tell us which kind of prompt it is.
    if(t.writable===false)return {...f,idle:false}
    if(t.writable!==true)return f
    let a
    try {
      const {result,runtime}=await cli('agent','list')
      if(runtime!==h.runtime || !Array.isArray(result.agents) || result.truncated!==false)return f
      const matching=result.agents.filter(a=>a.paneKey===`${t.tabId}:${t.leafId}`)
      if(matching.length>1)return f
      a=matching[0]
    } catch {return f}
    const s=a?.status?.state ?? a?.state ?? a?.status ?? null
    if(s==='working')return {...f,idle:false,status:'working'}
    if(['blocked','waiting'].includes(s))return {...f,idle:false,status:'blocked'}
    if(['idle','done'].includes(s))return {...f,idle:true,status:s}
    if(s!==null || a)return f
    try {
      const {runtime}=await cli('terminal','wait','--terminal',h.address,'--for','tui-idle','--timeout-ms','1500')
      return runtime===h.runtime ? {...f,idle:true,status:'idle'} : f
    } catch(e) {return e.code==='timeout' ? {...f,idle:false} : f}
  }

  return {inspect,
    async create({argv,cwd,env,label,name}) {
      await ready
      need(validLabel(label) && word(name) && Array.isArray(argv) && argv.length && argv.every(word) &&
        isAbsolute(argv[0]) && object(env) && Object.entries(env).every(([k,v])=>/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) &&
          typeof v==='string' && !v.includes('\0')),'invalid Orca launch')
      cwd=dir(cwd)
      const file=join(spool,label+'.sh'),title=name+' '+label
      // The CLI command contains only a private launcher path, never the seat environment.
      const script='rm -f -- "$0" || exit 1\n'+Object.entries({...env,HOME:home})
        .map(([k,v])=>`export ${k}=${quote(v)}\n`).join('')+'exec '+argv.map(quote).join(' ')+'\n'
      const fd=openSync(file,'wx',0o600)
      try {
        try {writeFileSync(fd,script)} finally {closeSync(fd)}
        let w
        for(let i=0;;i++) {
          try {w=await cli('worktree','show','--worktree','path:'+cwd);break}
          catch(e) {if(e.code!=='selector_not_found' || i>=20)throw e;await delay(500)}
        }
        const tree=w.result.worktree
        need(tree?.hostId==='local' && tree.path===cwd && word(tree.id) && word(w.runtime),'unexpected Orca worktree')
        const {result,runtime}=await cli('terminal','create','--worktree','path:'+cwd,'--title',title,
          '--command','exec /bin/sh '+quote(file))
        const t=result.terminal
        need(runtime===w.runtime && t?.worktreeId===tree.id && t.title===title,'unexpected Orca launch acknowledgment')
        return handle(t,runtime)
      } catch(e) {
        try {unlinkSync(file)} catch(cleanup) {if(cleanup.code!=='ENOENT')throw Error('Orca launcher cleanup failed')}
        throw e
      }
    },
    async send(h,text) {
      const now=await inspect(h)
      if(now.alive!==true || now.idle!==true)throw unsent(Error('not_idle'))
      const {result,runtime}=await cli('terminal','send','--terminal',h.address,'--text',text,'--enter')
      const s=result.send
      need(runtime===h.runtime && s?.handle===h.address && s.accepted===true &&
        (s.prompt?.processIncarnation===undefined || s.prompt.processIncarnation===h.incarnation),
        'ambiguous Orca send acknowledgment')
      // Acceptance of input is not observation of a new provider turn.
      return {turn:null,started:typeof s.turnStarted==='boolean'?s.turnStarted:null}
    },
    async read(h) {
      await ready
      need(await show(h),'terminal replaced')
      const {result,runtime}=await cli('terminal','read','--terminal',h.address,'--limit','2000')
      const t=result.terminal
      need(runtime===h.runtime && t?.handle===h.address && Array.isArray(t.tail) && t.tail.every(s=>typeof s==='string'),
        'invalid Orca terminal read')
      const complete=t.truncated===true || t.limited===true ? false : null
      return {text:t.tail.join('\n'),complete}
    },
    async close(h) {
      await ready
      const t=await show(h)
      need(t,'terminal replaced')
      const {result,runtime}=await cli('terminal','close','--terminal',h.address)
      need(runtime===h.runtime && result.close?.handle===h.address,'ambiguous Orca close acknowledgment')
      return inspect(h)
    },
    async list(label) {
      await ready
      const {result,runtime}=await cli('terminal','list','--limit','200')
      need(Array.isArray(result.terminals) && result.truncated===false && word(runtime),'incomplete Orca terminal list')
      const seen=result.terminals.filter(t=>local(t) && validLabel(labelOf(t)) && (!label || labelOf(t)===label))
        .map(t=>handle(t,runtime))
      need(new Set(seen.map(h=>h.label)).size===seen.length,'ambiguous Orca dispatch label')
      return seen
    }}
}
