import net from 'node:net'
import { execFile } from 'node:child_process'
import { lstatSync, realpathSync } from 'node:fs'
import { isAbsolute } from 'node:path'

const methods=new Set(['hello','server.status','terminal.list','terminal.run','terminal.get','terminal.send','terminal.wait'])
const check=(v,m)=>{if(!v) throw Error(m)}
function socketPath(p) {
  check(typeof p==='string' && isAbsolute(p) && realpathSync(p)===p &&
    lstatSync(p).isSocket() && lstatSync(p).uid===process.getuid(),'explicit owned Core socket required')
  return p
}
function result(row,id) {
  check(row?.jsonrpc==='2.0' && row.id===id,'invalid Core reply')
  if(row.error) {
    // No raw stdout, stderr, argv, env, packet or arbitrary server messages in errors.
    const k=row.error.data?.kind
    throw Error(typeof k==='string' && /^[a-z_]{1,40}$/.test(k)?k:'Core refused RPC')
  }
  check(row.result && typeof row.result==='object','missing Core result')
  return row.result
}
const budget=(m,p)=>m==='terminal.wait'?Math.ceil(p.timeout*1000)+5000:
  m==='terminal.send'?75000:15000

// Pinned hc/Core protocol, not a claim about an undocumented command-line spelling.
export function coreSocket(socket) {
  socketPath(socket)
  return {call(method,params={}) {
    check(methods.has(method),'unsupported Core method')
    return new Promise((yes,no)=>{
      const s=net.createConnection({path:socketPath(socket)})
      let buf=Buffer.alloc(0),id=1,settled=false
      const finish=(err,v)=>{if(settled)return;settled=true;clearTimeout(timer);s.destroy();err?no(err):yes(v)}
      const timer=setTimeout(()=>finish(Error('Core deadline')),budget(method,params))
      const send=(i,m,p)=>s.write(JSON.stringify({jsonrpc:'2.0',id:i,method:m,params:p})+'\n')
      s.once('connect',()=>send(1,'hello',{}))
      s.on('error',()=>finish(Error('Core unreachable')))
      s.on('close',()=>finish(Error('Core closed before ACK')))
      s.on('data',chunk=>{
        try {
          buf=Buffer.concat([buf,chunk]);check(buf.length<=1024*1024,'oversized Core reply')
          for(let n;(n=buf.indexOf(10))>=0;) {
            const row=JSON.parse(buf.subarray(0,n).toString('utf8'));buf=buf.subarray(n+1)
            if(row.id===undefined) continue
            const v=result(row,id)
            if(id===1 && method!=='hello'){id=2;send(id,method,params)}
            else {finish(null,v);return}
          }
        } catch(e){finish(e)}
      })
    })
  }}
}

// For a verified native hc build with a JSON/stdin entry. argv is trusted deployment
// configuration. No parameter, bearer, packet, socket or shell expansion in argv.
// Input is one params object; hc must print the method result as one JSON object.
export function hcExecutable({hc,socket,argv,home}) {
  socketPath(socket)
  check(isAbsolute(hc) && lstatSync(realpathSync(hc)).isFile() && isAbsolute(home) &&
    Array.isArray(argv) && argv.length>0 && argv.length<=12 && argv.filter(s=>s==='{method}').length===1 &&
    argv.every(s=>typeof s==='string' && s.length<=100 && !/[\r\n\0]/.test(s)),'invalid hc binding')
  return {call(method,params={}) {
    check(methods.has(method),'unsupported Core method')
    return new Promise((yes,no)=>{
      const args=argv.map(s=>s==='{method}'?method:s)
      const p=execFile(hc,args,{env:{HC_SOCKET:socketPath(socket),PATH:'/usr/bin:/bin',HOME:home},
        timeout:budget(method,params),killSignal:'SIGKILL',maxBuffer:1024*1024},(err,out)=>{
        if(err)return no(Error('hc refused or lost its reply'))
        try{const r=JSON.parse(out);check(r && typeof r==='object' && !Array.isArray(r) && !r.error,'bad hc result');yes(r)}
        catch{no(Error('invalid hc result'))}
      })
      p.stdin.on('error',()=>{});p.stdin.end(JSON.stringify(params)+'\n')
    })
  }}
}
