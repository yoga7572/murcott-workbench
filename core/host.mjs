import http from 'node:http'
import { chmodSync, lstatSync, realpathSync, unlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { homedir } from 'node:os'
import { check, hash, keyOK, openStore, initProject, privateDir } from './host-store.mjs'
import { engine, HOST_VERSION } from './host-engine.mjs'
import { PRODUCT_NAME, ENV_PREFIX } from '../mods/workbench/product.mjs'

const hdr={'X-Murcott-Protocol':String(HOST_VERSION),'Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}
function json(res,status,body) {
  res.writeHead(status,{...hdr,'Content-Type':'application/json; charset=utf-8'})
  res.end(JSON.stringify({...body,protocol:HOST_VERSION}))
}
async function body(req) {
  const chunks=[]; let n=0
  for await(const c of req) {
    n+=c.length; check(n<=1024*1024,413,'body too large'); chunks.push(c)
  }
  if(!n) return null
  try { return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))) }
  catch { check(false,400,'invalid UTF-8 JSON') }
}
const listen=(s,addr)=>new Promise((yes,no)=>{
  const fail=e=>{s.off('listening',ok);no(e)}, ok=()=>{s.off('error',fail);yes()}
  s.once('error',fail);s.once('listening',ok);s.listen(addr)
})
// The system allows a socket name about 103 bytes, and a data directory can be longer.
// So the socket has a short name of its own, made from the data directory, in a
// directory only this user can open. /tmp is second: programs that a CLI confines may
// still write there, and could put a socket of their own in its place.
export function socketFor(root,home=homedir()) {
  const leaf=hash(root).slice(0,16)+'.sock'
  const dir=[join(home,'.murcott','run'),join(realpathSync('/tmp'),'murcott-'+process.getuid())]
    .find(d=>Buffer.byteLength(join(d,leaf))<=103)
  privateDir(dir)
  return join(dir,leaf)
}
// surface({engine,socket,changed}) returns an async handler (req,res) that answers
// a request itself and resolves true, or resolves false to leave it to the /v1 API.
export async function startHost({root,port=null,adapters={},clock=Date.now,ownerFiles=true,empty=false,
  onAppend=()=>{},surface=null}={}) {
  check(port===null || Number.isInteger(port) && port>=0 && port<=65535)
  const st=openStore(root,{ownerFiles,empty})
  const e=engine(st,{adapters,clock,onAppend:(p,id)=>{onAppend(p,id);appended()}})
  let socket
  try {socket=socketFor(st.root)} catch(err) {st.close();throw err}
  const peers=new Set(), servers=[], conns=new Set()
  let timer,closing=false,ownedSocket=false
  const pump=client=>{
    try {
      // Replay and live take exactly this path. No backlog of privileged frames.
      const a=e.auth(client.token)
      if(client.blocked) return
      const rows=e.rows(a,client.project)
      for(const row of rows) if(row.seq>client.after) {
        const frame='id: '+row.seq+'\nevent: event\ndata: '+JSON.stringify({protocol:HOST_VERSION,event:row})+'\n\n'
        client.after=row.seq
        if(!client.res.write(frame)) {
          client.blocked=true
          client.res.once('drain',()=>{client.blocked=false;if(peers.has(client)) pump(client)})
          return
        }
      }
    } catch { peers.delete(client);client.res.end() }
  }
  const changed=()=>{for(const c of peers) pump(c)}
  const appended=()=>setImmediate(()=>{if(!closing) changed()})
  const extra=surface?.({engine:e,socket,host:st.host})
  const handle=async(req,res)=>{
    try {
      if(extra && await extra(req,res)) return
      const match=/^Bearer ([A-Za-z0-9_-]{43})$/.exec(req.headers.authorization??'')
      const token=match?.[1], writing=!['GET','HEAD'].includes(req.method)
      e.auth(token,writing) // reject unauthenticated bodies before consuming them
      const u=new URL(req.url,'http://local.invalid')
      check(u.origin==='http://local.invalid' && !u.hash)
      const path=u.pathname.slice(1).split('/').map(decodeURIComponent)
      check(path.every(keyOK)); const q=u.searchParams
      const b=writing?await body(req):null
      const a=e.auth(token,writing) // revalidate after an asynchronous body read
      if(req.method==='GET' && path.length===4 && path[0]==='v1' && path[1]==='projects' && path[3]==='stream') {
        const project=path[2]; e.scope(a,project)
        const last=req.headers['last-event-id']??q.get('after')??'0'
        check(typeof last==='string' && /^(0|[1-9][0-9]*)$/.test(last) && Number.isSafeInteger(Number(last)))
        e.rows(a,project)
        res.writeHead(200,{...hdr,'Content-Type':'text/event-stream; charset=utf-8','X-Accel-Buffering':'no'})
        res.flushHeaders()
        const c={token,project,after:Number(last),res}; peers.add(c)
        res.once('close',()=>peers.delete(c)); pump(c);return
      }
      const candidate=e.route(a,req.method,path,q,b,socket)
      const result=candidate instanceof Promise ? await candidate : candidate
      json(res,200,result)
    } catch(err) {
      if(res.headersSent) { res.end();return }
      // Ledger diagnostics can contain object names; invalid seat requests do not echo them.
      json(res,err.status??400,{error:err.status ? err.message : 'command rejected'})
    }
  }
  const server=()=>{
    const s=http.createServer(handle);servers.push(s)
    s.on('connection',c=>{conns.add(c);c.once('close',()=>conns.delete(c))})
    return s
  }
  const close=async()=>{
    if(closing) return
    closing=true; clearInterval(timer)
    for(const c of peers) c.res.end()
    for(const c of conns) c.destroy()
    try {
      await Promise.all(servers.filter(s=>s.listening).map(s=>new Promise(done=>s.close(done))))
      if(ownedSocket && lstatSync(socket,{throwIfNoEntry:false})?.isSocket()) unlinkSync(socket)
    } finally { st.close() }
  }
  try {
    const old=lstatSync(socket,{throwIfNoEntry:false})
    if(old) { check(old.isSocket(),500,'unexpected file at socket path');unlinkSync(socket) }
    await listen(server(),{path:socket}); ownedSocket=true; chmodSync(socket,0o600)
    let address=null
    if(port!==null) { const s=server(); await listen(s,{host:'127.0.0.1',port});address=s.address() }
    timer=setInterval(()=>{
      for(const c of peers) try { e.auth(c.token) }
      catch { peers.delete(c);c.res.end() }
    },1000); timer.unref()
    return {socket,address,close,add:st.add}
  } catch(err) { await close();throw err }
}
// Node 24 point releases without import.meta.main need a canonical path check.
const isMain=import.meta.main ?? (()=>{
  if(!process.argv[1]) return false
  try {return realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))} catch {return false}
})()
if(isMain) {
  try {
    const [op,...args]=process.argv.slice(2)
    const root=args[0]??process.env[ENV_PREFIX+'_DATA']??join(homedir(),'Library','Application Support',PRODUCT_NAME)
    if(op==='init' && args.length===3) initProject(root,args[1],args[2])
    else if(op==='serve' && args.length<=2) {
      if(args.length===2) check(/^[0-9]+$/.test(args[1]))
      const host=await startHost({root,port:args.length===2?Number(args[1]):null})
      console.log(JSON.stringify({protocol:HOST_VERSION,socket:host.socket,address:host.address}))
      const stop=()=>{host.close().catch(()=>{process.exitCode=1})}
      process.once('SIGINT',stop);process.once('SIGTERM',stop)
    } else throw Error('usage: node core/host.mjs init ROOT PROJECT OWNER | serve [ROOT [LOOPBACK_PORT]]')
  } catch(err) { console.error(err.message); process.exitCode=1 }
}
