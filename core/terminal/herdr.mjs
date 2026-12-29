import net from 'node:net'
import { spawn } from 'node:child_process'
import { after as wait } from '../after.mjs'
import { accessSync, constants, lstatSync, realpathSync } from 'node:fs'
import { basename,dirname,isAbsolute,join } from 'node:path'
import { asked } from './without.mjs'

const methods=new Set(['hello','server.status','terminal.list','terminal.run','terminal.get','terminal.send','terminal.wait','terminal.read','terminal.kill','terminal.interrupt'])
const errorKinds=new Set(['blocked','cancelled','delivery_interrupted','config','denied','finished','invalid_params',
  'invalid_template','machine_unknown','name_taken','needs_target','needs_update','not_found',
  'spawn_failed','status_mismatch','unavailable','unsupported_generation'])
// After typing, the Core still waits for its own files, and answers "unavailable"
// when that fails. "cancelled" has no byte count. "delivery_interrupted" may
// leave an unsubmitted paste in the terminal. None of these are safe to replay.
const doubtful=new Set(['unavailable','cancelled','delivery_interrupted'])
const check=(v,m)=>{if(!v) throw Error(m)}
// notSent: the Core positively had no part in the request, so repeating it is safe.
const unsent=e=>Object.assign(e,{notSent:true})
function socketIdentity(p) {
  try {
    const s=lstatSync(p,{bigint:true})
    if(isAbsolute(p) && realpathSync(p)===p && s.isSocket() && s.uid===BigInt(process.getuid()))
      return s.dev+':'+s.ino
  } catch {}
  throw unsent(Error('explicit owned Core socket required'))
}
function result(row,id,method) {
  check(row?.jsonrpc==='2.0' && row.id===id,'invalid Core reply')
  if(row.error) {
    const k=row.error.data?.kind
    if(!errorKinds.has(k)) throw Error('Core refused RPC')
    const e=Object.assign(Error(k),{kind:k})
    throw ['terminal.send','terminal.run'].includes(method) && doubtful.has(k) ? e : unsent(e)
  }
  check(row.result && typeof row.result==='object' && !Array.isArray(row.result),'missing Core result')
  return row.result
}
const budget=(m,p)=>m==='terminal.wait' && Number.isFinite(p.timeout)?Math.ceil(p.timeout*1000)+5000:
  m==='terminal.send'?75000:15000

// One hello and at most one method, on the same connection or child pipe.
function rpc(open,method,params,timeout,after,verifyHello=()=>{}) {
  return new Promise((yes,no)=>{
    let buf=Buffer.alloc(0),id=1,settled=false,pipe
    const finish=(err,v)=>{
      if(settled)return
      settled=true;cancel()
      try{pipe?.close()}catch{err??=Error('Core connection cleanup failed')}
      if(err && id===1) unsent(err) // only the hello was written
      err?no(err):yes(v)
    }
    const cancel=after(timeout,()=>finish(Error('Core deadline')))
    const send=(i,m,p)=>{
      if(settled)return
      try{pipe.write(JSON.stringify({jsonrpc:'2.0',id:i,method:m,params:p})+'\n')}
      catch{finish(Error('Core request could not be written'))}
    }
    const data=chunk=>{
      if(settled)return
      try {
        buf=Buffer.concat([buf,chunk]);check(buf.length<=1024*1024,'oversized Core reply')
        for(let n;(n=buf.indexOf(10))>=0;) {
          const line=buf.subarray(0,n);buf=buf.subarray(n+1)
          let row
          try{row=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(line))}
          catch{throw Error('invalid Core JSON')}
          if(row?.jsonrpc==='2.0' && row.id===undefined && typeof row.method==='string')continue
          const v=result(row,id,id===1 ? 'hello' : method)
          if(id===1)verifyHello(v)
          if(id===1 && method!=='hello'){id=2;send(id,method,params)}
          else {finish(null,v);return}
        }
      } catch(e){finish(e)}
    }
    try{pipe=open(()=>send(1,'hello',{}),data,finish)}
    catch(e){finish(e)}
  })
}

function wire(socket,method,params,timeout,after) {
  socketIdentity(socket)
  return rpc((ready,data,fail)=>{
    const s=net.createConnection({path:socket})
    s.once('connect',ready);s.on('data',data)
    s.on('error',()=>fail(Error('Core unreachable')))
    s.on('close',()=>fail(Error('Core closed before ACK')))
    return {write:v=>s.write(v),close:()=>s.destroy()}
  },method,params,timeout,after)
}

export function coreSocket(socket,{after=wait}={}) {
  socketIdentity(socket)
  return {call(method,params={}) {
    check(methods.has(method),'unsupported Core method')
    return wire(socket,method,params,budget(method,params),after)
  }}
}

export function hcExecutable({hc,socket,home,after=wait,now=()=>performance.now()}) {
  socketIdentity(socket)
  let executable
  try {
    check(isAbsolute(hc) && isAbsolute(home) && realpathSync(home)===home)
    executable=realpathSync(hc)
    const root=lstatSync(home)
    check(lstatSync(executable).isFile() && root.isDirectory() &&
      root.uid===process.getuid() && !(root.mode&0o077))
    accessSync(executable,constants.X_OK)
  } catch{throw Error('absolute executable and private hc home required')}
  return {call(method,params={}) {
    check(methods.has(method),'unsupported Core method')
    return connect(method,params)
  }}
  async function connect(method,params) {
    const limit=budget(method,params),deadline=now()+limit
    const bound=socketIdentity(socket)
    const expected=await wire(socket,'hello',{},limit,after) // never spawn if the designated endpoint is unavailable
    check(typeof expected.core?.id==='string' && expected.core.id.length &&
      Number.isSafeInteger(expected.generation),'missing Core identity')
    check(socketIdentity(socket)===bound,'Core socket changed before connect')
    const remaining=Math.floor(deadline-now())
    check(remaining>0,'Core deadline')
    return rpc((ready,data,fail)=>{
      const p=spawn(executable,['connect'],{cwd:home,shell:false,stdio:['pipe','pipe','ignore'],
        env:{HC_SOCKET:socket,PATH:'/usr/bin:/bin',HOME:home,TMPDIR:home,
          XDG_CONFIG_HOME:home,XDG_STATE_HOME:home,XDG_CACHE_HOME:home,
          XDG_DATA_HOME:home,XDG_RUNTIME_DIR:home}})
      p.once('spawn',ready)
      p.on('error',()=>fail(Error('hc connect unavailable')))
      p.on('close',()=>fail(Error('hc connect closed before ACK')))
      p.stdin.on('error',()=>fail(Error('hc connect input closed')))
      p.stdout.on('error',()=>fail(Error('hc connect output closed')))
      p.stdout.on('data',data)
      return {write:v=>p.stdin.write(v),close(){
        p.stdin.destroy();p.stdout.destroy()
        // Only this connect child, never the existing Core or its terminals.
        if(p.pid && p.exitCode===null && p.signalCode===null)p.kill('SIGKILL')
      }}
    },method,params,remaining,after,seen=>{
      check(seen.core?.id===expected.core.id && seen.generation===expected.generation &&
        socketIdentity(socket)===bound,'hc connect Core identity mismatch')
    })
  }
}

function canonical(p) {
  try {return join(realpathSync(dirname(p)),basename(p))} catch {throw unsent(Error('explicit owned Core socket required'))}
}
const LABEL='murcott_dispatch'
const STARTUP=10000 // the Core's own settling time
// Reads only the visible screen: asking for history can scroll a full-screen
// program under the hands of the person using it.
// The socket is looked up on every call, so the host may start before the Core.
export function open({socket,core={call:async(m,p)=>coreSocket(canonical(socket)).call(m,p)}}) {
  const ours=(t,h)=>t?.address===h.address && t.created_ms===h.created && t.labels?.[LABEL]===h.label
  const handle=t=>({address:t.address,created:t.created_ms,label:t.labels[LABEL]})
  // A dialog at startup is reported on a child record before the program itself reports.
  const word=t=>t.reported!==true ? null : t.status?.state ??
    (Object.values(t.records??{}).some(r=>r.state==='blocked') ? 'blocked' : null)
  // The Core answers a send to a program that is still drawing its first screen, or
  // that it lost and is restarting, with an error that proves nothing. Not idle, then.
  const settled=t=>Date.now()-t.created_ms>=STARTUP && !(t.pid===null && t.reason)
  // For a moment the program is still the `env` that is about to become it.
  function inFront(f) {
    const argv=asked(f.argv)
    return {pid:f.pid??null,name:argv===f.argv ? f.name : basename(argv[0]),argv,cwd:f.cwd}
  }
  const facts=t=>({alive:t.state==='live',exit:t.exit_code??null,
    // `pid` and `argv` are the program the terminal was started with, `foreground` who holds the keyboard now.
    pid:t.pid??null,argv:asked(t.argv)??null,
    foreground:t.foreground ? inFront(t.foreground) : null,
    idle:word(t)===null ? null : ['idle','done'].includes(word(t)) && settled(t),
    turn:t.reported===true && Number.isSafeInteger(t.turn) ? t.turn : null,
    // After a turn that failed the CLI stands at its prompt and the Core says "error" until the next one. That
    // word alone does not prove the turn is over, so it is not idle: the seat has to know that itself.
    failed:word(t)==='error' && settled(t),
    status:word(t)})
  const gone={alive:false,exit:null,foreground:null,idle:null,turn:null,status:null}
  async function inspect(h) {
    try {
      const t=await core.call('terminal.get',{terminal:h.address})
      return ours(t,h) ? facts(t) : gone
    } catch(e) {return e.kind==='not_found' ? gone : {...gone,alive:null}}
  }
  return {inspect,
    async create({argv,cwd,env,label,name}) {
      const t=await core.call('terminal.run',{argv,cwd,name,labels:{[LABEL]:label},env,
        no_parent:true,no_notify:true,wait:false,keep:false})
      check(/^t[1-9][0-9a-z]*$/.test(t.address) && Number.isSafeInteger(t.created_ms) && t.labels?.[LABEL]===label &&
        !t.template && !t.first_message && t.cwd===cwd && JSON.stringify(t.argv)===JSON.stringify(argv),
        'unexpected terminal launch')
      return handle(t)
    },
    // Types one line and submits it. The Core waits for a person's unfinished
    // draft and refuses a program that is showing a dialog. It pastes the text in
    // one piece, so a line break inside it does not submit. `turnOver`: the caller knows that the last
    // turn has ended, so "error" is no reason to refuse.
    async send(h,text,{turnOver=false}={}) {
      const now=await inspect(h)
      if(now.alive!==true || !(now.idle===true || turnOver && now.failed)) throw unsent(Error('not_idle'))
      const r=await core.call('terminal.send',{terminal:h.address,text,force:false,wait:false,
        ...(now.status==='idle' ? {if:'idle'} : {})}) // the Core has no guard for "done" and "error": work that starts in between gets the text too
      check(Number.isSafeInteger(r.turn),'ambiguous send acknowledgment')
      return {turn:r.turn,started:r.started??null}
    },
    // Presses the program's own stop key (Esc for one that reports its state). `outcome`: stopped,
    // exited, still_working, or unknown when the program does not say.
    async interrupt(h) {
      const t=await core.call('terminal.get',{terminal:h.address})
      check(ours(t,h),'terminal replaced')
      const r=await core.call('terminal.interrupt',{terminal:h.address})
      check(typeof r.outcome==='string','ambiguous stop acknowledgment')
      return {outcome:r.outcome}
    },
    async read(h) {
      const t=await core.call('terminal.get',{terminal:h.address})
      check(ours(t,h),'terminal replaced')
      const r=await core.call('terminal.read',{terminal:h.address,lines:0})
      return {text:r.text,complete:r.complete===true && r.how!=='screen'}
    },
    async close(h) {
      const t=await core.call('terminal.get',{terminal:h.address})
      check(ours(t,h),'terminal replaced')
      return facts(await core.call('terminal.kill',{terminal:h.address}))
    },
    async list(label) {
      const r=await core.call('terminal.list',{all:true,...(label ? {labels:{[LABEL]:label}} : {})})
      return r.terminals.filter(t=>t.labels?.[LABEL] && /^t[1-9][0-9a-z]*$/.test(t.address)).map(handle)
    }
  }
}
