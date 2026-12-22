import { spawn } from 'node:child_process'
import { readFileSync,lstatSync,realpathSync } from 'node:fs'
import { resolve,join,basename } from 'node:path'
import { fileURLToPath } from 'node:url'
import { after as wait } from '../after.mjs'
import { VERSION,PRODUCT,need,id,keys,dict,kinds,digest,request,answer,owner } from './protocol.mjs'

const bridge=fileURLToPath(new URL('../../plugins/wasm-host.mjs',import.meta.url))
const bundledManual=fileURLToPath(new URL('../../plugins/manual/manual.mjs',import.meta.url))
const max=1<<20
const safeName=s=>id(s)&&/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(s)
function file(p,cap=max) {
  need(realpathSync(p)===resolve(p),'UNSAFE_PATH')
  const st=lstatSync(p);need(st.isFile() && st.size<=cap && st.nlink===1,'UNSAFE_FILE')
  return readFileSync(p)
}
const sections=['seats','routes','templates','checks','reviews','mandates','notifications','plugins']
export function settings({project,identity,projectRoot,builtin={},user={}}) {
  owner(identity,project)
  need(realpathSync(projectRoot)===projectRoot&&basename(projectRoot)===project,'PROJECT_ROOT_MISMATCH')
  const dir=join(projectRoot,'meta-harness'), path=join(dir,'n8.json')
  let local={}
  try {local=JSON.parse(file(path,65536))}catch(e){if(e.code!=='ENOENT')throw e}
  const out=Object.fromEntries(sections.map(s=>[s,Object.create(null)]))
  for(const layer of [builtin,user,local]) {
    need(dict(layer) && Object.keys(layer).every(s=>sections.includes(s)))
    for(const [s,values] of Object.entries(layer)) {
      need(dict(values))
      for(const [k,v] of Object.entries(values)) {
        need(safeName(k)&&k!=='constructor'&&k!=='prototype')
        if(s==='routes') need(keys(v,'seat','reason')&&id(v.seat)&&typeof v.reason==='string')
        if(['templates','seats','plugins'].includes(s)) need(typeof v==='string'&&v.length<=16384)
        out[s][k]=structuredClone(v)
      }
    }
  }
  // This is a per-project snapshot, never an authority or a writable global default.
  return out
}
export function plugins({project,identity,roots,projectRoot,approved,nativeSandbox,exception,ms=3000,after=wait}) {
  owner(identity,project);need(typeof exception==='function','ANOMALY_SINK_REQUIRED');need(Number.isSafeInteger(ms)&&ms>0&&ms<=30000)
  const registry=new Map()
  function install(level,name) {
    need(['builtin','user','project'].includes(level)&&safeName(name))
    if(level==='project')need(typeof projectRoot==='string'&&realpathSync(projectRoot)===projectRoot&&
      basename(projectRoot)===project&&roots.project===join(projectRoot,'meta-harness','plugins'),'PROJECT_ROOT_MISMATCH')
    const dir=join(roots[level],name)
    const json=file(join(dir,'plugin.json'),8192), m=JSON.parse(json)
    need(keys(m,'version','kind','name','executable','permissions')&&m.version===VERSION&&
      m.name===name&&kinds.includes(m.kind)&&typeof m.executable==='string'&&
      /^[A-Za-z0-9][A-Za-z0-9_.-]{0,79}$/.test(m.executable)&&basename(m.executable)===m.executable&&
      Array.isArray(m.permissions)&&m.permissions.length===0,'BAD_MANIFEST')
    const bytes=file(join(dir,m.executable)), hash=digest(Buffer.concat([json,Buffer.from([0]),bytes]))
    if(level==='project')need(typeof approved==='function' && approved({project,actor:identity.actor,name,hash})===true,'CONFIRM_PLUGIN')
    const wasm=m.executable.endsWith('.wasm')
    const builtin=level==='builtin'&&name==='manual'&&m.kind==='handoff'&&bytes.equals(file(bundledManual))
    need(wasm||builtin||typeof nativeSandbox==='function','NO_NATIVE_ISOLATION')
    registry.set(name,{kind:m.kind,bytes,hash,wasm,builtin});return hash
  }
  function call(name,kind,op,body) {
    const entry=registry.get(name);need(entry && entry.kind===kind,'PLUGIN_NOT_BOUND')
    request(kind,op,body)
    const frame=JSON.stringify({version:VERSION,product:PRODUCT,project,kind,op,body})+'\n'
    need(Buffer.byteLength(frame)<=max)
    // Native launcher is installed by the trusted OS bootstrap, not loaded from settings.
    // It consumes the PINNED image, not a mutable project path, and returns an isolated child.
    let child
    try {child=entry.wasm||entry.builtin?spawn(process.execPath,['--max-old-space-size=48',entry.wasm?bridge:bundledManual],{
      cwd:'/',env:{},stdio:['pipe','pipe','ignore'],shell:false}):
      nativeSandbox({image:Buffer.from(entry.bytes),hash:entry.hash,project,kind,env:{},stdio:['pipe','pipe','ignore']})}
    catch {try{exception({project,plugin:name,code:'PLUGIN_START'})}catch{throw Error('ANOMALY_STORE')};throw Error('PLUGIN_START')}
    return new Promise((yes,no)=>{
      let done=false,n=0;const chunks=[]
      function fail(code) {
        if(done)return;done=true;cancel()
        try{child.kill('SIGKILL')}catch{}
        try{exception({project,plugin:name,code})}catch{return no(Error('ANOMALY_STORE'))};no(Error(code))
      }
      const cancel=after(ms,()=>fail('PLUGIN_TIMEOUT'))
      child.on('error',()=>fail('PLUGIN_START'))
      child.stdin.on('error',()=>fail('PLUGIN_PIPE'))
      child.stdout.on('error',()=>fail('PLUGIN_PIPE'))
      child.stdout.on('data',b=>{n+=b.length;if(n>max)fail('PLUGIN_LIMIT');else if(!done)chunks.push(b)})
      child.on('close',code=>{
        if(done)return
        if(code!==0)return fail('PLUGIN_EXIT')
        try {
          const s=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))
          need(s.endsWith('\n')&&!s.slice(0,-1).includes('\n'))
          const r=JSON.parse(s)
          need(keys(r,'version','result')&&r.version===VERSION)
          const v=answer(kind,op,r.result)
          done=true;cancel();yes(v)
        }catch{fail('PLUGIN_PROTOCOL')}
      })
      child.stdin.end(entry.wasm?JSON.stringify({module:entry.bytes.toString('base64'),frame})+'\n':frame)
    })
  }
  return Object.freeze({install,call})
}
