import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { coreSocket,hcExecutable } from '../core/dispatch/hc.mjs'
import { temp } from './n7-fixture.mjs'

test('both hc bindings: negotiated wire and private stdin/argv boundary',async t=>{
  const root=temp(t),socket=join(root,'c.sock'),seen=[]
  const server=net.createServer(s=>{
    s.setEncoding('utf8');let buf=''
    s.on('data',c=>{buf+=c;for(let n;(n=buf.indexOf('\n'))>=0;){
      const q=JSON.parse(buf.slice(0,n));buf=buf.slice(n+1);seen.push(q.method)
      const r=JSON.stringify({jsonrpc:'2.0',id:q.id,result:{method:q.method}})
      s.write(r.slice(0,12));s.write(r.slice(12)+'\n')
    }})
  })
  await new Promise((yes,no)=>{server.once('error',no);server.listen(socket,yes)})
  try {
    assert.deepEqual(await coreSocket(socket).call('server.status',{}),{method:'server.status'})
    assert.deepEqual(seen,['hello','server.status'])
    const script=join(root,'fixture.cjs')
    writeFileSync(script,[
      "const fs=require('node:fs'),p=JSON.parse(fs.readFileSync(0,'utf8'));",
      "if(JSON.stringify(process.argv).includes('sample-token'))process.exit(5);",
      "console.log(JSON.stringify({method:process.argv[2],socket:process.env.HC_SOCKET,received:p.env.TOKEN==='sample-token'}))"
    ].join('\n'))
    const c=hcExecutable({hc:process.execPath,socket,home:root,argv:[script,'{method}']})
    assert.deepEqual(await c.call('terminal.run',{env:{TOKEN:'sample-token'}}),
      {method:'terminal.run',socket,received:true})
    assert.throws(()=>c.call('server.stop',{}))
  } finally {await new Promise(yes=>server.close(yes))}
})
