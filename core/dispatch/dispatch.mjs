import { closeSync,existsSync,fsyncSync,mkdirSync,openSync,readFileSync,renameSync,unlinkSync,writeFileSync } from 'node:fs'
import { dirname,isAbsolute,join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { ENV_PREFIX as E,PRODUCT_COMMAND as CLI } from '../../mods/workbench/product.mjs'
import { claimWriter,digest,privateDir } from './workspace.mjs'

const BIN=fileURLToPath(new URL('./bin',import.meta.url))
const ident=s=>typeof s==='string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(s) && s!=='.' && s!=='..'
const safePath=s=>typeof s==='string' && isAbsolute(s) && s.length<=700 && !/[\x00-\x1f\x7f]/.test(s)
const ENV=['PROJECT','SOCKET','TASK','TOKEN'].map(k=>E+'_'+k).sort().join()
// notSent marks a failure that positively reached nobody; the caller may retry.
const fail=(code,message,notSent=true)=>{throw Object.assign(Error(message),{code,notSent})}
const need=(v,m)=>{if(!v) fail('invalid_dispatch',m)}

export function briefing(role,path) {
  const head='Task packet: '+JSON.stringify(path)+'. Read all of it before you act. '
  return head+(role==='dev' ?
    'When the change is done, git commit it, run '+CLI+' candidate "one-line note", then pipe the real output of the '+
      'checks into '+CLI+' receipt --done (or --blocked if you cannot finish). Do not push.' :
    'This is a read-only review: change nothing. Run '+CLI+' counter "problem and how to reproduce it" once per problem, '+
      'then pipe the real output of your checks into '+CLI+' receipt --done.')
}

// A created, renamed or removed name survives a power loss only once its directory is synced.
function syncDirectory(path) {const fd=openSync(path,'r');try {fsyncSync(fd)} finally {closeSync(fd)}}

// One project's dispatches. A dispatch is opened (native CLI started in its own
// checkout) and later sent (packet handed over), each at most once. The journal
// directory of a dispatch is what survives a restart:
//   route.json     assignment and checkout, before the terminal exists
//   terminal.json  the label of the launch, then the address the backend gave
//   sending        exists from just before typing; left behind means "unsure"
//   sent.json      positive acknowledgment
export function createDispatch({terminal,spool,bindWriter=claimWriter,syncDir=syncDirectory}) {
  privateDir(spool)
  const attempts=new Map()
  const file=(a,name)=>join(a.dir,name)
  const load=(a,name)=>existsSync(file(a,name)) ? JSON.parse(readFileSync(file(a,name),'utf8')) : null
  function save(a,name,value) {
    const tmp=file(a,name+'.'+randomUUID())
    writeFileSync(tmp,Buffer.isBuffer(value)?value:JSON.stringify(value)+'\n',{flag:'wx',mode:0o600,flush:true})
    renameSync(tmp,file(a,name));syncDir(a.dir)
  }
  function at(ref) {
    need(ident(ref),'dispatch reference required')
    if(!attempts.has(ref)) {
      const a={ref,dir:join(spool,digest(Buffer.from(ref))),seen:false,facts:null,fault:null}
      a.route=load(a,'route.json');a.terminal=load(a,'terminal.json');a.sent=load(a,'sent.json')
      attempts.set(ref,a)
    }
    return attempts.get(ref)
  }
  const phase=a=>a.sent ? 'sent' : existsSync(file(a,'sending')) ? 'unsure' : a.terminal?.handle ? 'opened' : 'none'
  function status(ref) {
    const a=at(ref), f=a.facts
    return {phase:phase(a),seen:a.seen,alive:f?.alive??null,exit:f?.exit??null,idle:f?.idle??null,
      status:f?.status??null,fault:a.fault,
      ended:!!a.sent && Number.isSafeInteger(f?.turn) && f.turn>a.sent.turn && f.idle===true}
  }
  function register(ref,route) {
    const a=at(ref), r=structuredClone(route)
    need(phase(a)==='none','dispatch already has a terminal')
    need([r.project,r.task,r.seat,r.line,r.job].every(ident) && r.ref===ref &&
      [r.rev,r.gen].every(n=>Number.isSafeInteger(n) && n>0) &&
      ['dev','review'].includes(r.tree?.role) && safePath(r.tree.cwd),'invalid dispatch route')
    mkdirSync(a.dir,{recursive:true,mode:0o700});syncDir(dirname(a.dir))
    if(r.tree.role==='dev') bindWriter(r.tree,ref,r.after??null)
    save(a,'route.json',r);a.route=r
  }
  async function look(a) {
    a.facts=await terminal.inspect(a.terminal.handle);a.seen=true
    return a.facts
  }
  // issue() mints the seat credential. It runs only when a program is really about
  // to start, because it retires the credential of any earlier one.
  async function open(ref,{argv,path,name,issue}) {
    const a=at(ref), before=phase(a)
    if(before==='sent' || before==='unsure') fail('already_sent','packet already sent; the terminal cannot be reopened')
    need(a.route && safePath(argv?.[0]) && argv.every(s=>typeof s==='string' && s.length && !s.includes('\0')) &&
      typeof path==='string' && path.split(':').every(safePath),'invalid seat command')
    try {
      // A launch whose acknowledgment was lost is found again by its label.
      if(a.terminal && !a.terminal.handle) {
        const handle=(await terminal.list(a.terminal.label))[0]
        if(handle) {a.terminal={...a.terminal,handle};save(a,'terminal.json',a.terminal)}
      }
      if(a.terminal?.handle) {
        const f=await look(a)
        if(f.alive===null) fail('terminal_unreachable','terminal backend did not answer')
        if(f.alive) {a.fault=null;return}
      }
      const seat=issue(), r=a.route
      need(Object.keys(seat).sort().join()===ENV,'invalid seat environment')
      const env={...seat,PATH:BIN+':'+path,[E+'_MACHINE']:'local'}
      if(r.tree.role==='dev') Object.assign(env,{[E+'_WORKTREE']:r.tree.cwd,[E+'_BRANCH']:r.tree.branch,[E+'_META']:r.tree.meta})
      const label=randomUUID()
      a.terminal={label};save(a,'terminal.json',a.terminal)
      const handle=await terminal.create({argv,cwd:r.tree.cwd,env,label,name:name+'-'+label.slice(0,8)})
      a.terminal={label,handle};save(a,'terminal.json',a.terminal)
      a.fault=null
      await look(a)
    } catch(e) {
      a.fault=e.code==='terminal_unreachable' ? e.code : 'open_failed'
      if(e.code && Object.hasOwn(e,'notSent')) throw e
      fail('open_failed','the terminal did not start: '+e.message)
    }
  }
  // still() throws when the assignment ended meanwhile. It runs after the last
  // wait before the point of no return, so no newer dispatch can slip between.
  async function send(ref,bytes,still=()=>{}) {
    const a=at(ref), now=phase(a)
    if(now==='sent' || now==='unsure') fail('already_sent','packet already sent, or its outcome is unknown; it is never sent twice')
    if(now!=='opened' || !a.seen) fail('not_open','open the terminal first')
    need(Buffer.isBuffer(bytes) && bytes.length>0 && bytes.length<=262144,'invalid packet')
    const f=await look(a)
    if(f.alive!==true || f.idle!==true) fail('not_idle','the terminal is not idle; nothing was sent')
    const path=file(a,'packet.md')
    save(a,'packet.md',bytes)
    need(readFileSync(path).equals(bytes),'packet readback mismatch')
    still()
    writeFileSync(file(a,'sending'),'',{flag:'wx',mode:0o600,flush:true});syncDir(a.dir)
    let ack
    try {ack=await terminal.send(a.terminal.handle,briefing(a.route.tree.role,path))}
    catch(e) {
      if(e.notSent===true) {
        unlinkSync(file(a,'sending'));syncDir(a.dir);a.fault='not_sent'
        fail('not_sent','nothing was sent; safe to retry: '+e.message)
      }
      fail('send_unknown','the outcome of the send is unknown; it will not be repeated',false)
    }
    a.sent={turn:ack.turn,bytes:bytes.length,sha256:digest(bytes)};save(a,'sent.json',a.sent);a.fault=null
    await look(a).catch(()=>{}) // it was idle a moment ago; show what it does now
    return bytes.length
  }
  // Types the owner's words. begin() records the attempt after the last wait; the
  // caller keeps the outcome, and this only tells a sure "no" (notSent) from a doubt.
  async function say(ref,text,begin) {
    const a=at(ref);if(!a.terminal?.handle) fail('not_open','open the terminal first')
    const f=await look(a)
    if(f.alive!==true || f.idle!==true) fail('not_idle','the terminal is not idle; nothing was typed')
    begin()
    const ack=await terminal.send(a.terminal.handle,text)
    await look(a).catch(()=>{})
    return ack
  }
  return {register,open,send,say,status,
    route:ref=>at(ref).route,
    // The exact line send() types for this dispatch.
    opening:ref=>{const a=at(ref);return a.route && briefing(a.route.tree.role,file(a,'packet.md'))},
    blame:(ref,code)=>{at(ref).fault=code},
    // Also takes up a known terminal again after a restart. Only ever looks.
    async poll(ref) {
      const a=at(ref);if(!a.terminal?.handle || a.facts?.alive===false) return false
      const was=JSON.stringify(status(ref));await look(a)
      return JSON.stringify(status(ref))!==was
    },
    // Only attach to the exact terminal created for this dispatch. The backend also
    // checks the dispatch label before reporting it live, even after an address is reused.
    async existing(ref,expectedProgram=null) {
      const a=at(ref), h=a.terminal?.handle
      if (!h || !/^t[1-9][0-9a-z]*$/.test(h.address) || !Number.isSafeInteger(h.created)) return null
      const facts=await terminal.inspect(h)
      if (facts.alive!==true) return null
      // A side question belongs to the original CLI, never an unconfirmed launch or a foreground child.
      if (expectedProgram && (phase(a)!=='sent' || facts.argv?.[0]!==expectedProgram ||
        !Number.isSafeInteger(facts.pid) || facts.status==='blocked' ||
        (facts.foreground && facts.foreground.pid!==facts.pid))) return null
      return {handle:h.address+'@'+h.created,cwd:a.route.tree.cwd}
    },
    async read(ref) {
      const a=at(ref);if(!a.terminal?.handle) return null
      const f=await terminal.inspect(a.terminal.handle)
      if(f.alive===null) return {state:'unknown',text:'',complete:false}
      try {return {state:f.alive?'live':'finished',...await terminal.read(a.terminal.handle)}}
      catch {return {state:f.alive?'live':'finished',text:'',complete:false}}
    }}
}
