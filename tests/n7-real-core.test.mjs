import test from 'node:test'
import assert from 'node:assert/strict'
import { accessSync,constants,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync } from 'node:fs'
import { basename,dirname,join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { coreSocket,hcExecutable } from '../core/dispatch/hc.mjs'
import { createDispatch } from '../core/dispatch/dispatch.mjs'
import { ENV_PREFIX as E } from '../mods/workbench/product.mjs'
import { inputGate } from '../core/dispatch/input.mjs'
import { identity,payload,route,temp } from './n7-fixture.mjs'

const opt=k=>process.env[E+'_N7_'+k]
const enabled=['EXCLUSIVE','SOCKET','HC','BINDING','HC_RPC_ARGV'].some(k=>opt(k)!==undefined)
test('opt-in: native terminal on a specifically designated empty test Core', {skip:!enabled,timeout:100000}, async t=>{
  assert.equal(opt('EXCLUSIVE'),'fresh-test-core','explicit exclusive test Core attestation required')
  const socket=opt('SOCKET'),hc=opt('HC')
  assert.ok(socket?.startsWith('/') && hc?.startsWith('/'),'two absolute paths required')
  assert.ok(lstatSync(socket).isSocket());accessSync(hc,constants.X_OK)
  const root=temp(t),home=join(root,'home');mkdirSync(home,{mode:0o700})
  const wire=coreSocket(socket),binding=opt('BINDING')??'hc'
  assert.ok(['hc','wire'].includes(binding))
  let core=wire
  if(binding==='hc') {
    assert.ok(opt('HC_RPC_ARGV'),'supply the verified hc JSON/stdin argv for this build; or explicitly select wire')
    core=hcExecutable({hc,socket,home,argv:JSON.parse(opt('HC_RPC_ARGV'))})
  }
  // Compare native executable's selected identity to the independently designated socket.
  // Never start/stop Core. Do not inspect or kill any existing terminal.
  const status=await wire.call('server.status',{}),selected=await core.call('server.status',{})
  assert.ok(status.core?.id && status.core.id===selected.core?.id && status.pid===selected.pid)
  assert.equal(status.live,0);assert.equal(status.finished,0)
  const listed=await core.call('terminal.list',{all:true})
  assert.deepEqual(listed.terminals,[]);assert.deepEqual(listed.machines,[])

  const prog=join(root,'fixture.cjs'),proof=join(root,'observed.json')
  writeFileSync(prog,[
    "const fs=require('node:fs');const osc=s=>process.stdout.write('\\x1b]7501;state='+s+'\\x1b\\\\');",
    "const [file,tokenKey,projectKey]=process.argv.slice(2);",
    "setTimeout(()=>process.exit(9),20000).unref();",
    "let text='',ran=false;process.stdin.setEncoding('utf8');process.stdin.on('data',s=>{",
    "text+=s;if(ran || !/[\\r\\n]/.test(text))return;ran=true;osc('working');",
    "try{const m=/任务包 (\"(?:[^\"\\\\]|\\\\.)*\")；/.exec(text); const packet=fs.readFileSync(JSON.parse(m[1]),'utf8');",
    "if(process.env[tokenKey]!=='fixture-only' || process.env[projectKey]!=='p') throw Error();",
    "fs.writeFileSync(file,JSON.stringify({cwd:process.cwd(),packet}),{flag:'wx'});",
    "setTimeout(()=>osc('done'),900)}catch{setTimeout(()=>osc('error'),900)}",
    "setTimeout(()=>process.exit(0),4500)});osc('idle');"
  ].join('\n')+'\n',{mode:0o600,flag:'wx'})
  const tree={role:'review',cwd:root,branch:null,base:'1'.repeat(40),meta:null}
  const r=route(root,tree),exe=realpathSync(process.execPath)
  Object.assign(r,{argv:[exe,prog,proof,E+'_TOKEN',E+'_PROJECT'],foreground:basename(exe),
    foregroundArgv:[exe,prog],path:dirname(exe)+':/usr/bin:/bin',timeout:10})
  const manager=createDispatch({core,routes:[r],lease:inputGate({exclusiveController:true}).lease,live:async()=>{}}),x=payload(r)
  assert.equal(await manager.deliver(x),x.bytes.length)
  const observed=await manager.settled(identity,'d','dev')
  assert.equal(observed.turnOK,true,JSON.stringify(observed))
  assert.equal(observed.stage,'回合结束未回执');assert.equal(observed.receipt,null)
  assert.deepEqual(JSON.parse(readFileSync(proof)),{cwd:root,packet:x.bytes.toString('utf8')})
  let last
  for(let i=0;i<100;i++){
    last=await manager.refresh(identity,'d','dev')
    if(last.health==='exited')break
    await sleep(100)
  }
  assert.equal(last.health,'exited');assert.equal(last.canDispatch,false)
})
