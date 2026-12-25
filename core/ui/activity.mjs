import { closeSync,constants,createReadStream,fstatSync,openSync,readdirSync,readSync,realpathSync,statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute,join,relative } from 'node:path'
import { setImmediate as breathe } from 'node:timers/promises'
import { createZstdDecompress } from 'node:zlib'
import { hash } from '../host-store.mjs'
import { redact } from './files.mjs'

// The conversation of one dispatch, read from the files the native CLIs write for
// themselves. Their format is not a public interface, so an unknown row is skipped,
// never an error. Nothing here writes, and no provider ID leaves this module.
const CHUNK=1024*1024, LONGEST=32*CHUNK, WHOLE=256*CHUNK, PAGE=200, TEXT=20000, DETAIL=2000, LINES=40, TITLE=200
const CACHED_DAYS=128, CACHED_NAMES=8192
export const sessionHomes=(env=process.env)=>({
  claude:join(env.CLAUDE_CONFIG_DIR || join(homedir(),'.claude'),'projects'),
  codex:join(env.CODEX_HOME || join(homedir(),'.codex'),'sessions')})
export const sessionKind=vendor=>({anthropic:'claude',openai:'codex'})[vendor]??null

const str=v=>typeof v==='string' && v.length>0 ? v : null
const object=v=>v!==null && typeof v==='object' && !Array.isArray(v) ? v : {}
const list=v=>Array.isArray(v) ? v : []
const parse=v=>{try {return JSON.parse(v)} catch {return null}}
const bare=s=>s.replace(/\x1b(?:\][^\x07\x1b]*(?:\x07|\x1b\\)|\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g,'').replace(/\r\n?/g,'\n')
  .replace(/[\x00-\x08\x0b-\x1f\x7f]/g,'')
// Masked before it is cut: half of a secret is no longer recognizable as one.
const cut=(s,n)=>s.length>n ? s.slice(0,n)+'…' : s
const prose=s=>cut(redact(bare(s)),TEXT)
const oneLine=s=>cut(redact(bare(s)).replace(/\s+/g,' ').trim(),TITLE)
function output(s) {
  if(!str(s) || s.length>4*CHUNK) return s ? '…' : null
  const all=redact(bare(s)).trim();if(!all) return null
  const tail=all.split('\n').slice(-LINES).join('\n').slice(-DETAIL)
  return tail.length<all.length ? '…\n'+tail : tail // the end of a test run is what matters
}
const plain=v=>typeof v==='string' ? v : list(v).map(b=>str(b?.text)).filter(Boolean).join('\n')
const stamp=v=>{const n=typeof v==='number' ? v : Date.parse(v);return Number.isFinite(n) ? n : null}

function within(cwd,real) {
  if(!str(cwd) || !isAbsolute(cwd)) return false
  const inside=p=>p===real || p.startsWith(real+'/')
  if(inside(cwd)) return true
  try {return inside(realpathSync(cwd))} catch {return false}
}
const FIELDS=['file_path','notebook_path','path','pattern','url','query','description','skill','command','cmd','name','prompt']
function toolTitle(name,input,cwd) {
  const i=object(input)
  const v=str(i.command) ?? FIELDS.map(k=>str(i[k])).find(Boolean) ?? name
  return oneLine(isAbsolute(v) && within(v,cwd) ? relative(cwd,v) || '.' : v)
}
const toolName=n=>oneLine(n.replace(/^mcp__(.+?)__/,'$1: '))

// --- Claude Code: ROOT/<cwd with every other character as "-">/<session>.jsonl
const QUIET=new Set(['Read','Edit','Write','NotebookEdit','MultiEdit','Glob']) // the title already says it
function ownerWords(r) {
  if(r.isMeta || r.isCompactSummary || r.isVisibleInTranscriptOnly) return null
  if(r.origin?.kind && r.origin.kind!=='human') return null
  let s=plain(r.message?.content).replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g,'')
  const tag=n=>new RegExp('<'+n+'>([\\s\\S]*?)</'+n+'>').exec(s)?.[1]
  const lead=/^\s*<([a-z-]+)>/.exec(s)?.[1]
  if(['command-name','command-message'].includes(lead)) return [tag('command-name'),tag('command-args')].filter(Boolean).join(' ').trim()
  if(lead==='bash-input') return '!'+tag('bash-input')
  if(r.origin?.kind!=='human' && (r.rowSource==='harness' || lead) || /^\[Request interrupted by user/.test(s)) return null
  return s
}
const claude={
  files(root,{cwd}) {
    const name=cwd.replace(/[^A-Za-z0-9]/g,'-')
    const dirs=name.length<=200 ? [name] : names(root).filter(n=>n.startsWith(name.slice(0,200)+'-'))
    return dirs.flatMap(d=>names(join(root,d)).filter(n=>n.endsWith('.jsonl')).map(n=>join(root,d,n)))
  },
  // A `claude -p` that the seat started itself is a tool of the seat, not this conversation.
  head(r) {return str(r.cwd) ? {cwd:r.cwd,at:stamp(r.timestamp),nested:/^sdk/.test(r.entrypoint??'')} : null},
  reader(x) {
    return r=>{
      if(r.isSidechain || r.agentId || !within(r.cwd,x.cwd)) return
      const at=stamp(r.timestamp), key=r.forkedFrom?.messageUuid ?? r.uuid ?? 'line '+x.line()
      if(r.type==='attachment') {
        const a=object(r.attachment)
        if(a.type==='queued_command' && a.origin?.kind==='human' && !a.isMeta) x.text(a.source_uuid??key,at,'owner',plain(a.prompt))
        return
      }
      const content=r.message?.content
      if(r.type==='assistant') {
        if(r.message?.model==='<synthetic>' && !r.isApiErrorMessage) return
        list(content).forEach((b,i)=>{
          if(b?.type==='text') x.text(key+'.'+(r.apiBlockIndex??'')+'.'+i,at,'seat',b.text)
          else if(b?.type==='tool_use' && str(b.id) && str(b.name))
            x.tool(b.id,at,{name:toolName(b.name),title:toolTitle(b.name,b.input,x.cwd),status:'running',quiet:QUIET.has(b.name)})
        })
      } else if(r.type==='user') {
        for(const b of list(content)) if(b?.type==='tool_result')
          x.result(b.tool_use_id,b.is_error===true ? 'error' : 'ok',plain(b.content))
        if(!list(content).some(b=>b?.type==='tool_result')) x.text(key,at,'owner',ownerWords(r))
      }
    }
  }
}

// --- Codex: ROOT/YYYY/MM/DD/rollout-<local start time>-<id>.jsonl, later the same as .jsonl.zst
const pad=n=>String(n).padStart(2,'0')
function shellWords(v) {
  const argv=list(v).filter(s=>typeof s==='string')
  return typeof v==='string' ? v : /(?:^|\/)(?:ba|z|da)?sh$/.test(argv[0]??'') && /^-\w*c$/.test(argv[1]??'') ? argv[2]??'' : argv.join(' ')
}
function codexCall(p,cwd) {
  const args=p.type==='function_call' ? object(parse(p.arguments)) : {}, raw=str(p.input)??''
  const action=object(p.action)
  const command=args.cmd ?? args.command ?? action.command
  if(command) return {name:'shell',title:oneLine(shellWords(command))}
  if(p.name==='apply_patch' || raw.startsWith('*** Begin Patch'))
    return {name:'apply_patch',title:oneLine([...raw.matchAll(/^\*\*\* (?:Add|Update|Delete) File: (.+)$/gm)].map(m=>m[1]).join(', ') || 'apply_patch'),quiet:true}
  // Newer versions wrap every action in a small script.
  const inner=/\bcmd\s*:\s*("(?:[^"\\]|\\.)*")/.exec(raw)
  if(inner && parse(inner[1])) return {name:'shell',title:oneLine(parse(inner[1]))}
  return {name:toolName(p.name??'tool'),title:toolTitle(p.name??'tool',args,cwd)}
}
function codexItem(i,cwd) {
  const failed=i.status==='failed' || i.status==='declined'
  const is=(name,title,bad=failed,detail=null,quiet=false)=>({name,title,status:bad ? 'error' : i.status==='in_progress' ? 'running' : 'ok',detail,quiet})
  switch(i.type) {
    case 'CommandExecution': return is('shell',oneLine(shellWords(i.command)),
      failed || Number.isInteger(i.exit_code) && i.exit_code!==0,i.aggregated_output)
    case 'FileChange': return is('apply_patch',oneLine(Object.keys(object(i.changes)).map(f=>toolTitle('',{path:f},cwd)).join(', ')),failed,null,true)
    case 'McpToolCall': return is(oneLine((i.server??'mcp')+': '+(i.tool??'')),toolTitle(i.tool??'mcp',i.arguments,cwd),
      failed || !!i.error,str(i.error?.message) ?? plain(i.result?.content))
    case 'WebSearch': return is('web_search',oneLine(str(i.query)??'web_search'))
    default: return null
  }
}
const callOutput=v=>typeof v==='string' ? parse(v)?.output ?? v : plain(v)
// Enumerate local calendar dates, not 24-hour intervals. The dispatch's opening time
// filters a shared listing; it is never part of what a day remembers.
const calendarDay=(time,offset)=>{
  const d=new Date(time)
  return new Date(d.getFullYear(),d.getMonth(),d.getDate()+offset,12)
}
const rollout=/^rollout-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)-(\d\d)-.+\.jsonl(\.zst)?$/
function codexDays() {
  const cache=new Map()
  let size=0
  function forget(dir) {
    const old=cache.get(dir)
    if(old) {size-=old.rows.length;cache.delete(dir)}
  }
  function read(dir) {
    const rows=[]
    for(const name of readdirSync(dir).sort()) {
      const m=rollout.exec(name)
      if(m) rows.push({name:m[5] ? name.slice(0,-4) : name,at:Date.parse(m[1]+'T'+m[2]+':'+m[3]+':'+m[4])})
    }
    return rows
  }
  function listing(dir,hot) {
    try {
      if(hot) {forget(dir);return read(dir)}
      const stat=statSync(dir), old=cache.get(dir)
      if(!stat.isDirectory()) {forget(dir);return []}
      if(old && old.ino===stat.ino && old.mtimeMs===stat.mtimeMs) {
        cache.delete(dir);cache.set(dir,old);return old.rows
      }
      forget(dir)
      const rows=read(dir), after=statSync(dir)
      // If it changed across the read, use this result once but do not certify it.
      if(after.ino===stat.ino && after.mtimeMs===stat.mtimeMs && rows.length<=CACHED_NAMES) {
        cache.set(dir,{ino:stat.ino,mtimeMs:stat.mtimeMs,rows});size+=rows.length
        while(cache.size>CACHED_DAYS || size>CACHED_NAMES) forget(cache.keys().next().value)
      }
      return rows
    } catch {forget(dir);return []} // Neither a missing day nor a failed read is cached.
  }
  return (root,{opened},now)=>{
    const found=new Set(), hot=calendarDay(now,-1), last=calendarDay(now,1)
    const d=new Date(Math.max(calendarDay(opened,-1),calendarDay(now,-60)))
    for(;d<=last;d.setDate(d.getDate()+1)) {
      const dir=join(root,String(d.getFullYear()),pad(d.getMonth()+1),pad(d.getDate()))
      for(const r of listing(dir,d>=hot)) if(!(r.at<opened-2000)) found.add(join(dir,r.name))
    }
    return [...found]
  }
}
const codex={
  head(r) {
    if(r.type!=='session_meta') return null
    const p=object(r.payload), from=p.source
    return {cwd:p.cwd,at:stamp(p.timestamp) ?? stamp(r.timestamp),
      nested:from!==undefined && (typeof from!=='string' || from==='exec') || (p.thread_source??'user')!=='user'}
  },
  reader(x) {
    let here=false, session=null, paged=false, open=[]
    return r=>{
      const p=object(r.payload), at=stamp(r.timestamp)
      if(r.type==='session_meta') {here=within(p.cwd,x.cwd);session??=p.id;paged=p.history_mode==='paginated';return}
      if(r.type==='turn_context') {here=within(p.cwd,x.cwd);return}
      if(!here) return
      if(r.type==='event_msg') {
        if(p.type==='task_started') {open=[];return}
        if(p.type==='turn_aborted' || p.type==='task_complete') {for(const c of open) x.result(c.id,p.type==='turn_aborted' ? 'error' : 'ok',null);open=[];return}
        if(!paged && (p.type==='user_message' || p.type==='agent_message'))
          return x.text(session+'.'+x.line(),at,p.type==='user_message' ? 'owner' : 'seat',p.message)
        if(p.type!=='item_completed' || p.thread_id && p.thread_id!==session) return
        const i=object(p.item)
        if(i.type==='UserMessage') return x.text(i.id,at,'owner',plain(i.content))
        if(i.type==='AgentMessage' || i.type==='Plan') return x.text(i.id,at,'seat',str(i.text) ?? plain(i.content))
        const t=codexItem(i,x.cwd);if(!t) return
        // The finished action takes the place of the call that announced it.
        const call=open.find(c=>!c.used);if(call) call.used=true
        x.tool(call?.id ?? i.id,at,t)
      } else if(r.type==='response_item') {
        if(['function_call','custom_tool_call','local_shell_call'].includes(p.type) && str(p.call_id)) {
          open.push({id:p.call_id,used:false})
          x.tool(p.call_id,at,{...codexCall(p,x.cwd),status:'running'})
        } else if(['function_call_output','custom_tool_call_output'].includes(p.type)) {
          const call=open.find(c=>c.id===p.call_id);open=open.filter(c=>c!==call)
          if(call?.used) return x.settle(p.call_id)
          const text=str(callOutput(p.output))??'', code=/(?:exited with code|Exit code:?|"exit_code":)\s*(-?\d+)/i.exec(plain(p.output))
          const status=parse(p.output)?.metadata?.exit_code ?? (code ? Number(code[1]) : 0)
          x.result(p.call_id,status===0 && !/^Script failed/.test(text) ? 'ok' : 'error',text)
        }
      }
    }
  }
}
function names(dir) {try {return readdirSync(dir).sort()} catch {return []}}

// Opened for each read and never followed through a link.
function readAt(path,at,size) {
  const fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
  try {
    const st=fstatSync(fd);if(!st.isFile()) return null
    const want=Math.min(size,Math.max(0,st.size-at)), buf=Buffer.allocUnsafe(want);let n=0
    while(n<want) {const got=readSync(fd,buf,n,want-n,at+n);if(!got) break;n+=got}
    return buf.subarray(0,n)
  } finally {closeSync(fd)}
}

// The first bytes of a compressed file, or all of it up to `most`.
async function unpack(path,most) {
  const parts=[];let n=0
  const from=createReadStream(path,{flags:constants.O_RDONLY|constants.O_NOFOLLOW}), out=createZstdDecompress()
  from.on('error',e=>out.destroy(e));from.pipe(out)
  try {for await(const c of out) {parts.push(c);n+=c.length;if(n>=most) break}} finally {from.destroy();out.destroy()}
  return Buffer.concat(parts)
}

// `task`: {ref,kind,cwd,opened,until,opening}. `until()` is when the next round took over the
// same checkout, or null. `opening` is the line Murcott itself typed.
function follow(task,root,clock,api) {
  const epoch=hash(task.ref+clock()+Math.random()).slice(0,8)
  const items=[], byKey=new Map(), files=new Map()
  let rev=0, running=null
  function put(key,at,fields) {
    const old=byKey.get(key)
    if(!old) {
      const item={at,...fields,id:'a'+hash(task.ref+' '+key).slice(0,16),rev:++rev}
      byKey.set(key,item);items.push(item);return
    }
    if(Object.entries(fields).some(([k,v])=>old[k]!==v)) Object.assign(old,fields,{rev:++rev})
  }
  const sink={cwd:task.cwd,
    text(key,at,by,text) {
      if(!str(text) || !text.trim() || by==='owner' && text.trim()===task.opening) return
      put('t '+key,at,{kind:'text',by,text:prose(text)})
    },
    tool(key,at,{name,title,status,detail=null,quiet=false}) {
      // A copied or reread call does not undo the result it already has.
      if(status==='running' && byKey.has('u '+key)) return
      put('u '+key,at,{kind:'tool',name,title:title||name,status,quiet,detail:quiet && status!=='error' ? null : output(detail)})
    },
    result(key,status,detail) {
      const t=byKey.get('u '+key)
      if(t) put('u '+key,t.at,{status,detail:t.quiet && status!=='error' ? null : output(detail)})
    },
    settle(key) {const t=byKey.get('u '+key);if(t?.status==='running') put('u '+key,t.at,{status:'ok'})}
  }
  // Decided once per file, from its first rows only; another checkout's file is never read further.
  async function admit(f,size) {
    const head=f.packed ? await unpack(f.path,CHUNK) : readAt(f.path,0,CHUNK), end=head.lastIndexOf(10)
    for(const line of end<0 ? [] : head.subarray(0,end).toString('utf8').split('\n')) {
      const row=parse(line), h=row && api.head(object(row));if(!h) continue
      let same=h.cwd===task.cwd;if(!same) try {same=realpathSync(h.cwd)===task.cwd} catch {}
      f.use=same && !h.nested && (h.at===null || h.at>=task.opened-2000 && h.at<(task.until?.() ?? Infinity)-2000);f.start=h.at??0
      return
    }
    if(size>=CHUNK || f.packed) f.use=false
  }
  async function drain(f) {
    const whole=f.packed ? await unpack(f.path,WHOLE) : null, size=whole ? whole.length : f.size
    let want=CHUNK
    while(f.at<size) {
      const some=Math.min(want,size-f.at), buf=whole ? whole.subarray(f.at,f.at+some) : readAt(f.path,f.at,some);if(!buf?.length) break
      const end=buf.lastIndexOf(10)
      if(end<0) {
        if(f.at+buf.length>=size) break // still being written
        if(want<LONGEST) {want*=4;continue}
        f.at+=buf.length;f.skip=true;continue
      }
      let from=0
      if(f.skip) {from=buf.indexOf(10)+1;f.skip=false}
      for(let nl;from<=end;from=nl+1) {
        nl=buf.indexOf(10,from);f.line++
        const row=nl>from ? parse(buf.toString('utf8',from,nl)) : null
        if(row!==null && typeof row==='object') try {f.read(row)} catch {} // a row of an unknown shape
      }
      f.at+=end+1;want=CHUNK
      await breathe()
    }
  }
  async function scan() {
    const before=rev, had=found()
    for(const path of api.files(root,task,clock())) if(!files.has(path)) files.set(path,{use:null,at:0,size:-1,line:0,skip:false})
    const fresh=[]
    for(const [path,f] of files) {
      if(f.use===false) continue
      let st;f.path=path;f.packed=false
      try {st=statSync(path)} catch {
        if(task.kind!=='codex') continue
        try {f.path=path+'.zst';st=statSync(f.path);f.packed=true} catch {continue}
      }
      if(st.size===f.size && st.ino===f.ino) continue
      if(f.ino!==undefined && (st.ino!==f.ino || st.size<f.at)) Object.assign(f,{at:0,line:0,skip:false,read:null,use:null})
      f.size=st.size;f.ino=st.ino
      try {if(f.use===null) await admit(f,st.size)} catch {f.size=-1;continue}
      if(f.use) fresh.push(f)
    }
    for(const f of fresh.sort((a,b)=>a.start-b.start)) {
      f.read??=api.reader({...sink,line:()=>f.line})
      try {await drain(f)} catch {f.size=-1}
    }
    return rev!==before || found()!==had
  }
  const found=()=>[...files.values()].some(f=>f.use)
  return {found,
    // One read at a time; whoever asks meanwhile shares it.
    refresh:()=>running??=scan().finally(()=>{running=null}),
    finish() {for(const i of items) if(i.status==='running') Object.assign(i,{status:'error',rev:++rev})},
    // A cursor says how many items the client has and how new they are.
    page(after) {
      const m=/^([0-9a-f]{8})\.(\d{1,12})\.(\d{1,12})$/.exec(after??''), known=m?.[1]===epoch
      const seen=known ? Number(m[2]) : 0, have=known ? Math.min(Number(m[3]),items.length) : 0
      const upto=Math.min(items.length,have+PAGE)
      return {cursor:epoch+'.'+rev+'.'+upto,more:upto<items.length,
        items:[...items.slice(0,have).filter(i=>i.rev>seen),...items.slice(have,upto)]
          .map(({id,at,kind,by,text,name,title,status,detail})=>
            kind==='text' ? {id,at,kind,by,text} : {id,at,kind,name,title,status,detail})}
    }}
}

// A dispatch is followed from the first time somebody looks at it.
export function createActivity({homes,clock=Date.now,keep=16}) {
  const open=new Map(), kinds={claude,codex:{...codex,files:codexDays()}}
  return {
    async read(task,after,ended) {
      let f=open.get(task.ref)
      if(!f) f=follow(task,homes[task.kind],clock,kinds[task.kind])
      open.delete(task.ref);open.set(task.ref,f) // most recent last
      if(open.size>keep) open.delete(open.keys().next().value)
      await f.refresh();f.ended=ended;if(ended) f.finish()
      return {found:f.found(),...f.page(after)}
    },
    // Costs a directory listing and a stat unless a file has grown.
    async poll() {
      let news=false
      for(const f of open.values()) if(!f.ended) news=await f.refresh().catch(()=>false) || news
      return news
    }
  }
}
