import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,statSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { coreSocket,hcExecutable } from '../core/terminal/herdr.mjs'
import { temp } from './n7-fixture.mjs'

const quote=s=>"'"+s.replaceAll("'","'\\''")+"'"
const hello={core:{id:'n7-fixture',name:'n7'},generation:1}

test('both hc bindings: short socket despite long input path, negotiated private pipes',async t=>{
  const root=temp(t),input=join(root,'long input '+('x'.repeat(103))),home=join(input,'hc home')
  mkdirSync(input,{mode:0o700});mkdirSync(home,{mode:0o700})
  assert.ok(Buffer.byteLength(input)>104,'fixture reproduces Darwin path limit')
  // Only the socket is exempt from TMPDIR. No chdir, inherited env change or
  // shared fixed socket. /tmp resolves to /private/tmp on macOS.
  const sockDir=mkdtempSync(join(realpathSync('/tmp'),'n7s-'))
  t.after(()=>rmSync(sockDir,{recursive:true,force:true}))
  const socket=join(sockDir,'c.sock'),log=join(input,'launches'),seen=[]
  assert.ok(Buffer.byteLength(socket)<104)
  assert.equal(statSync(sockDir).mode&0o077,0)
  const server=net.createServer(s=>{
    s.setEncoding('utf8');let buf=''
    s.on('error',()=>{})
    s.on('data',c=>{buf+=c;for(let n;(n=buf.indexOf('\n'))>=0;){
      const q=JSON.parse(buf.slice(0,n));buf=buf.slice(n+1);seen.push(q)
      const result=q.method==='hello'?hello:{method:q.method,received:q.params.env?.TOKEN==='sample-token'}
      const r=JSON.stringify({jsonrpc:'2.0',id:q.id,result})
      s.write(r.slice(0,12));s.write(r.slice(12)+'\n')
    }})
  })
  await new Promise((yes,no)=>{server.once('error',no);server.listen(socket,yes)})
  try {
    assert.deepEqual(await coreSocket(socket).call('server.status',{}),{method:'server.status',received:false})
    assert.deepEqual(seen.splice(0),[
      {jsonrpc:'2.0',id:1,method:'hello',params:{}},{jsonrpc:'2.0',id:2,method:'server.status',params:{}}])

    const fixture=join(input,'bridge.cjs')
    writeFileSync(fixture,[
      "const [mode,log,home,socket,...argv]=process.argv.slice(2);",
      "const {appendFileSync}=require('node:fs');",
      "if(argv.length!==1 || argv[0]!=='connect' || process.cwd()!==home || process.env.HC_SOCKET!==socket) process.exit(5);",
      "for(const k of ['HOME','TMPDIR','XDG_CONFIG_HOME','XDG_RUNTIME_DIR']) if(process.env[k]!==home) process.exit(6);",
      "appendFileSync(log,mode+'\\n');",
      "process.stdin.resume();",
      "if(mode==='mismatch') process.stdin.once('data',()=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id:1,result:{core:{id:'wrong'},generation:1}})+'\\n'));",
      "if(mode==='bad') process.stdin.once('data',()=>{process.stderr.write('canary-secret');process.stdout.write('canary-secret\\n')});",
      "if(mode==='cut') process.stdin.once('data',()=>{process.stderr.write('canary-secret');process.exit(4)});",
      "if(mode==='bridge'){const up=require('node:net').createConnection({path:socket});up.on('error',()=>process.exit(7));process.stdin.pipe(up);up.pipe(process.stdout)};"
    ].join('\n'))
    const executable=mode=>{
      const hc=join(input,'fake hc '+mode)
      writeFileSync(hc,'#!/bin/sh\nexec '+[process.execPath,fixture,mode,log,home,socket].map(quote).join(' ')+' "$@"\n',
        {mode:0o700,flag:'wx'})
      return hc
    }
    const hc=executable('bridge')
    const c=hcExecutable({hc,socket,home})
    assert.throws(()=>c.call('server.stop',{}))
    assert.deepEqual(await c.call('terminal.run',{env:{TOKEN:'sample-token'}}),{method:'terminal.run',received:true})
    assert.deepEqual(seen.splice(0),[
      {jsonrpc:'2.0',id:1,method:'hello',params:{}}, // direct ownership probe
      {jsonrpc:'2.0',id:1,method:'hello',params:{}}, // fresh hc pipe
      {jsonrpc:'2.0',id:2,method:'terminal.run',params:{env:{TOKEN:'sample-token'}}}])

    for(const [mode,error] of [['mismatch','hc connect Core identity mismatch'],
      ['bad','invalid Core JSON'],['cut','hc connect closed before ACK']]){
      const bad=hcExecutable({hc:executable(mode),socket,home})
      await assert.rejects(bad.call('terminal.run',{env:{TOKEN:'sample-token'}}),
        e=>e.message===error && !e.message.includes('canary-secret'))
      assert.deepEqual(seen.splice(0),[{jsonrpc:'2.0',id:1,method:'hello',params:{}}])
    }
    const before=readFileSync(log,'utf8')
    assert.equal(before,'bridge\nmismatch\nbad\ncut\n')
    await new Promise(yes=>server.close(yes))
    await assert.rejects(c.call('terminal.run',{}),/explicit owned Core socket required|Core unreachable/)
    assert.equal(readFileSync(log,'utf8'),before,'disconnected fixture must not spawn hc')
  } finally {if(server.listening)await new Promise(yes=>server.close(yes))}
})
