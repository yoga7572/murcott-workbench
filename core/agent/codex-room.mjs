// An owner-started interactive CLI can lazily create its rollout on the first
// turn. Associate it with the actual foreground process, never the newest
// transcript in a directory. Read only that process's open rollout, and only
// beneath its authorized local Codex sessions directory.
import { execFile } from 'node:child_process'
import { constants, closeSync, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs'
import { basename, isAbsolute, join, relative, sep } from 'node:path'

const idPattern = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}'
const rollout = new RegExp('^rollout-\\d{4}-\\d{2}-\\d{2}T\\d{2}-\\d{2}-\\d{2}-('+idPattern+')(?:_'+idPattern+')?\\.jsonl$','i')
const MAX = 8*1024*1024, HEADER=256*1024
const identity = st => String(st.dev)+':'+String(st.ino)
const local = (st,uid) => st.isFile() && st.nlink===1n && st.uid===uid
const complete = (fd,from,max,size) => {
  const buf=Buffer.alloc(Math.min(max,size-from))
  let n=0
  while(n<buf.length){const got=readSync(fd,buf,n,buf.length-n,from+n);if(!got)throw Error('short read');n+=got}
  const end=buf.lastIndexOf(10)+1
  return {offset:from+end, lines:buf.subarray(0,end).toString('utf8').split('\n').slice(0,-1), caughtUp:from+buf.length===size && end===buf.length}
}
function opened(home,path,cwd,expected,oldIdentity,fn) {
  if (!home || !isAbsolute(home) || !isAbsolute(path) || /[\x00-\x1f\x7f]/u.test(path)) return null
  let fd
  try {
    const root=realpathSync(join(home,'sessions')), name=relative(root,path).split(sep)
    const m=rollout.exec(name.at(-1))
    if(name.length!==4 || !/^\d{4}$/.test(name[0]) || !/^\d{2}$/.test(name[1]) || !/^\d{2}$/.test(name[2]) || !m ||
       realpathSync(path)!==path || (expected && expected!==m[1])) return null
    const before=lstatSync(path,{bigint:true}),uid=BigInt(process.getuid())
    if(!local(before,uid) || (oldIdentity && oldIdentity!==identity(before))) return null
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    const st=fstatSync(fd,{bigint:true})
    if(!local(st,uid)||identity(st)!==identity(before)||st.size<before.size||st.size>BigInt(Number.MAX_SAFE_INTEGER))return null
    const size=Number(st.size), header=complete(fd,0,HEADER,size).lines[0]
    if(!header)return null
    const meta=JSON.parse(header)
    if(meta.type!=='session_meta'||meta.payload?.id!==m[1]||meta.payload.cwd!==cwd||
       meta.payload.forked_from_id||meta.payload.parent_thread_id||meta.payload.source!=='cli')return null
    const out=fn({fd,size,id:m[1],identity:identity(st),meta:meta.payload,born:Number(st.birthtimeMs)})
    const end=lstatSync(path,{bigint:true})
    if(!local(end,uid)||identity(st)!==identity(end)||end.size<st.size||realpathSync(path)!==path)return null
    return out
  } catch{return null} finally{if(fd!==undefined)closeSync(fd)}
}
export const verifyCodexRollout=(home,path,cwd,expected,oldIdentity)=>
  Boolean(oldIdentity && opened(home,path,cwd,expected,oldIdentity,()=>true))

// lsof is present on macOS; no account, environment dump or process arguments
// are obtained. Inject the observer in tests instead of running a native CLI.
function openFiles(pid) {
  return new Promise(resolve=>execFile('/usr/sbin/lsof',['-nP','-a','-p',String(pid),'-Fn'],{
    env:{},timeout:1200,maxBuffer:2*1024*1024
  },(e,stdout)=>resolve(e?null:stdout.split('\n').filter(l=>l.startsWith('n')).map(l=>l.slice(1)))))
}
export function observeCodexRoom(home,{files=openFiles}={}) {
  return async (seat,facts) => {
    const front=facts?.foreground, native=seat.native
    if(facts?.alive!==true || !front || !Number.isSafeInteger(front.pid) || front.pid<2 ||
      front.cwd!==native.cwd || ![front.name,front.argv?.[0]].some(v=>typeof v==='string' && basename(v)==='codex')) return null
    if(native.pid && native.pid!==front.pid)return {changed:true}
    const paths=await files(front.pid)
    if(!Array.isArray(paths))return null
    const names=[...new Set(paths.filter(p=>rollout.test(basename(p))))]
    // A new CLI may have no rollout before its first turn, but a known session
    // can never be silently replaced by a different or missing one.
    if(!names.length)return native.expected||seat.sessionId ? null : {pid:front.pid,empty:true,caughtUp:true,records:[]}
    // Even if one file matches a previously known session, two open rollouts
    // make the foreground association ambiguous. Wait instead of guessing.
    if(names.length!==1)return null
    const good=[]
    for(const path of names){
      const info=opened(home,path,native.cwd,seat.sessionId||native.expected,native.identity,({fd,size,id,identity,born,meta})=>{
        // A fresh room is never entitled to a previous Codex conversation,
        // even if it shares the project. Do not read its message records.
        const date=Date.parse(meta.timestamp)
        if(!seat.sessionId && !native.expected && (!Number.isFinite(native.launchAt) ||
          !Number.isFinite(born) || born<native.launchAt || (Number.isFinite(date)&&date<native.launchAt)))
          return {pid:front.pid,path,id,identity,preexisting:true}
        const from=native.cursor||0
        if(from>size)return null
        const part=complete(fd,from,MAX,size)
        if(!part.lines.length && from<size && !part.caughtUp && size-from>=MAX)return null
        return {pid:front.pid,path,id,identity,cursor:part.offset,caughtUp:part.caughtUp,records:part.lines.map(l=>JSON.parse(l))}
      })
      if(info)good.push(info)
    }
    if(good.length!==1)return {changed:true}
    const info=good[0]
    if(seat.transcriptPath && seat.transcriptPath!==info.path)return {changed:true}
    return info
  }
}
