// The terminals the window shows: `core/pane` knows only what openTerminals returns.
// Starting, inspecting, listing and killing go to the Core one call at a time; live
// streams all go through one `murcott-term bridge` child (shell/term/BRIDGE.md).
import { spawn } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { basename,dirname,isAbsolute,join } from 'node:path'
import { coreSocket,open } from './herdr.mjs'
import { printTo } from './tty.mjs'

const DATA=0,CREDIT=1,CLOSE=2,RESIZE=3,FACTS=5,AUTOMATIC=6,OPEN=16,OPENED=17,REFUSED=18
const HEADER=9,MAX_PAYLOAD=16<<20,PIECE=64<<10
const check=(v,m)=>{if(!v) throw Error(m)}
const cells=n=>Number.isInteger(n) && n>0 && n<=65535

// The Core gives an address to another terminal one day; with the creation time it is this one.
const handleOf=t=>t.address+'@'+t.created_ms
function parse(handle) {
  const m=/^(t[1-9][0-9a-z]*)@([0-9]{1,15})$/.exec(handle)
  check(m,'not a terminal handle')
  return {address:m[1],created:Number(m[2])}
}

function frame(channel,kind,payload) {
  const h=Buffer.alloc(HEADER)
  h.writeUInt32LE(channel,0);h[4]=kind;h.writeUInt32LE(payload.length,5)
  return Buffer.concat([h,payload])
}
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32LE(n);return b}
const grid=(cols,rows)=>{const b=Buffer.alloc(4);b.writeUInt16LE(cols);b.writeUInt16LE(rows,2);return b}

// Calls `take` for each whole frame, however the bytes were cut on the way.
function reader(take) {
  let rest=Buffer.alloc(0)
  return chunk=>{
    rest=rest.length ? Buffer.concat([rest,chunk]) : chunk
    while(rest.length>=HEADER) {
      const end=HEADER+rest.readUInt32LE(5)
      check(end<=HEADER+MAX_PAYLOAD,'oversized frame')
      if(rest.length<end) return
      const f=rest.subarray(0,end)
      rest=rest.subarray(end)
      take(f.readUInt32LE(0),f[4],f.subarray(HEADER))
    }
  }
}

// One view. What arrives before the handlers are set waits for them, in order: at most
// the Core's window, since nothing of it was reported as consumed.
function view(send) {
  let onData,onClose,waiting=[],over=null,letGo=false
  const flush=()=>{
    if(!onData && !letGo) return
    while(waiting.length && !letGo) onData(waiting.shift())
    if(over && onClose) {const [f,why]=[onClose,over];onClose=null;f(why)}
  }
  const type=(kind,bytes)=>{for(let i=0;i<bytes.length && !over && !letGo;i+=PIECE) send(kind,bytes.subarray(i,i+PIECE))}
  const stream={
    onData(fn) {onData=fn;flush()},
    onClose(fn) {onClose=fn;flush()},
    write:bytes=>type(DATA,bytes),
    writeAutomatic:bytes=>type(AUTOMATIC,bytes),
    // A hidden pane measures 0x0. No program can be told that, so the last size stays.
    resize(cols,rows) {if(!over && !letGo && cells(cols) && cells(rows)) send(RESIZE,grid(cols,rows))},
    consumed(bytes) {if(!over && !letGo && bytes>0) send(CREDIT,u32(Math.min(bytes,0xffffffff)))},
    detach() {if(!over && !letGo) {letGo=true;waiting=[];send(CLOSE,Buffer.alloc(0))}}
  }
  return {
    // Not part of what a view is given: the colours are the same for all of them.
    display(colors) {if(!over && !letGo) send(FACTS,Buffer.from(JSON.stringify(colors)))},
    data(bytes) {if(!letGo) {waiting.push(bytes);flush()}},
    close(why) {over??=letGo && why.reason==='lost' ? {reason:'detached'} : why;flush()},
    stream
  }
}

// One bridge process and everything that runs through it.
function startBridge(executable,socket) {
  const child=spawn(executable,['--socket',socket,'bridge'],{shell:false,env:{},stdio:['pipe','pipe','inherit']})
  const streams=new Map() // channel -> {opened, refused, view}
  let last=0,gone=false
  // Only live streams keep the host running; the bridge ends when the host does.
  child.unref()
  const hold=()=>{for(const s of [child.stdin,child.stdout]) streams.size ? s.ref?.() : s.unref?.()}
  const drop=channel=>{streams.delete(channel);hold()}
  const lost=()=>{
    gone=true
    const all=[...streams.values()];streams.clear();hold()
    for(const s of all) {
      s.refused(Object.assign(Error('the terminal bridge ended'),{kind:'bridge_lost'}))
      handled(s,()=>s.view.close({reason:'lost'}))
    }
  }
  // A handler that throws loses its own stream, not the bridge everybody uses.
  const handled=(s,f)=>{try{f()}catch(e) {console.error('terminal stream:',e);s.view.stream.detach()}}
  const take=(channel,kind,payload)=>{
    const s=streams.get(channel)
    if(!s) return
    if(kind===DATA) handled(s,()=>s.view.data(payload))
    else if(kind===OPENED) {
      if(s.changed) s.view.display(s.changed)
      s.open=true;s.opened(s.view.stream)
    }
    else if(kind===REFUSED) {
      const {kind:why,message}=JSON.parse(payload)
      drop(channel);s.refused(Object.assign(Error(message),{kind:why}))
    } else if(kind===CLOSE) {
      const {reason,exit_code,signal}=JSON.parse(payload)
      drop(channel)
      handled(s,()=>s.view.close({reason,...(exit_code==null ? {} : {exitCode:exit_code}),...(signal==null ? {} : {signal})}))
    }
  }
  const read=reader(take)
  child.stdout.on('data',chunk=>{try{read(chunk)}catch(e) {
    // Nothing after this can be trusted.
    console.error('terminal bridge:',e.message);gone=true;child.stdout.destroy();child.kill('SIGKILL')
  }})
  child.stdin.on('error',()=>{}) // 'close' below tells the same
  child.on('error',lost) // it never started
  child.on('exit',()=>{gone=true})
  child.on('close',lost) // after its last output was read
  hold()
  return {
    get gone() {return gone},
    // One still opening is told when it has opened.
    display(colors) {for(const s of streams.values()) {if(s.open) s.view.display(colors);else s.changed=colors}},
    open(request) {
      const channel=++last,send=(kind,payload)=>{if(!gone) child.stdin.write(frame(channel,kind,payload))}
      return new Promise((opened,refused)=>{
        streams.set(channel,{opened,refused,view:view(send)});hold()
        send(OPEN,Buffer.from(JSON.stringify(request)))
      })
    }
  }
}

// The Core's own folders are in its environment, and a terminal starts from that. There they
// would hide the person's settings from git, gh and the like, so each gets the person's own value back.
// Empty means not set, by the rules for these folders; the Core has no way to take a name out.
export const personsOwn=env=>Object.fromEntries(
  ['XDG_CONFIG_HOME','XDG_STATE_HOME','XDG_RUNTIME_DIR'].map(name=>[name,env[name]??'']))

// `socket`: the Core's. `bridge`: path of the murcott-term executable. Neither has to
// answer yet; both are looked up when needed. `base`: environment every terminal starts with.
export function openTerminals({socket,bridge,base={}}) {
  check(isAbsolute(socket) && isAbsolute(bridge),'absolute socket and bridge paths required')
  const call=async(method,params)=>coreSocket(join(realpathSync(dirname(socket)),basename(socket))).call(method,params)
  let current=null,display=null // the colours the page draws in, once it has said so

  async function attach(handle,{cols,rows,history=0}) {
    const {address,created}=parse(handle)
    check(cells(cols) && cells(rows),'a terminal needs 1 to 65535 columns and rows')
    const request={terminal:address,created_ms:created,cols,rows,history,...(display ? {display} : {})}
    const reused=current && !current.gone
    if(!reused) current=startBridge(bridge,socket)
    try {return await current.open(request)}
    catch(e) {
      // It had died before this call and the news came later. Attaching twice does no harm.
      if(reused && e.kind==='bridge_lost') return attach(handle,{cols,rows,history})
      throw e
    }
  }

  return {attach,
    // `{fg,bg,cursor}` as #rrggbb. New terminals start with them; those that are shown hear of a change
    // at once, the others when they are shown again. True when this backend can use them.
    setDisplay(colors) {
      if(JSON.stringify(colors)!==JSON.stringify(display)) {display={...colors};if(current && !current.gone) current.display(display)}
      return true
    },
    async create({cwd,argv=[process.env.SHELL || '/bin/zsh','-l'],env={},cols,rows,labels={}}) {
      check(isAbsolute(cwd),'the working directory must be an absolute path')
      // The Core takes a bare word as the name of one of its templates first.
      check(argv[0]?.includes('/'),'the program must be given as a path')
      check(cells(cols) && cells(rows),'a terminal needs 1 to 65535 columns and rows')
      const t=await call('terminal.run',{argv,cwd,env:{...base,...env},labels,size:{cols,rows},...(display ? {display} : {}),no_parent:true,no_notify:true,wait:false,keep:false})
      check(!t.template,'unexpected terminal launch')
      parse(handleOf(t))
      return {handle:handleOf(t)}
    },
    // Puts bytes on the terminal's screen as if a program there had written them.
    async print(handle,bytes) {
      const {address,created}=parse(handle),t=await call('terminal.get',{terminal:address})
      check(t.created_ms===created && t.state==='live' && Number.isSafeInteger(t.pid),'the terminal is over')
      await printTo(t.pid,bytes)
    },
    // The adapter's own reading of a record. It also compares a label it puts on its
    // terminals; here address and creation time are the whole identity.
    async inspect(handle) {
      return open({core:{call:async(m,p)=>({...await call(m,p),labels:undefined})}}).inspect(parse(handle))
    },
    // Done when the terminal is over, whoever ended it.
    async kill(handle) {
      const {address,created}=parse(handle)
      try {
        const t=await call('terminal.get',{terminal:address})
        if(t.created_ms===created && t.state==='live') await call('terminal.kill',{terminal:address})
      } catch(e) {if(e.kind!=='not_found') throw e}
    },
    // Every terminal of this Core, ended ones too; the caller knows its own by their labels.
    // Those on other machines it may be joined to (`box/t7`) are not this window's.
    async list() {
      const {terminals}=await call('terminal.list',{all:true})
      return terminals.filter(t=>!t.address.includes('/')).map(t=>({handle:handleOf(t),cwd:t.cwd,labels:t.labels??{},alive:t.state==='live'}))
    }
  }
}
