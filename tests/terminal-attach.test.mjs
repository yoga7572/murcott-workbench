import test,{ after } from 'node:test'
import assert from 'node:assert/strict'
import { execFile,execFileSync,spawnSync } from 'node:child_process'
import { chmodSync,existsSync,mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { openTerminals } from '../core/terminal/attach.mjs'
import { STUCK,until } from './patience.mjs'

const here=p=>fileURLToPath(new URL(p,import.meta.url))
const WINDOW=256*1024,SIZE={cols:80,rows:24,history:1000}
// Short, because the Core's socket lives in it.
function folder(t) {
  const dir=realpathSync(mkdtempSync('/tmp/mta-'))
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  return dir
}
// A live stream keeps its host running, so none may be left when the tests are over.
const live=new Set()
after(()=>{for(const s of live) s.detach()})
// Everything a view was told. By default it reports what it got as drawn, like a window does.
function watch(stream,{draws=true}={}) {
  live.add(stream)
  const v={stream,bytes:0,text:'',closed:null,draws}
  stream.onData(b=>{v.bytes+=b.length;v.text+=Buffer.from(b).toString('latin1');if(v.draws) stream.consumed(b.length)})
  stream.onClose(why=>{assert.equal(v.closed,null,'closed twice');v.closed=why})
  v.type=s=>stream.write(Buffer.from(s))
  v.sees=async mark=>{await until(()=>v.text.includes(mark) || v.closed,'to see '+mark);assert.ok(v.text.includes(mark),JSON.stringify([v.closed,v.text.slice(-300)]))}
  v.ends=async()=>{await until(()=>v.closed,'the end of a stream');return v.closed}
  return v
}
const quiet=async v=>{for(let n=-1;n!==v.bytes;) {n=v.bytes;await sleep(500)}}

function fake(t) {
  const dir=folder(t),bridge=join(dir,'bridge')
  writeFileSync(bridge,`#!/bin/sh\nexec '${process.execPath}' '${here('./terminal-fixtures/fake-bridge.mjs')}' "$@"\n`)
  chmodSync(bridge,0o755)
  return openTerminals({socket:join(dir,'none.sock'),bridge})
}
const pidOf=v=>Number(/pid=(\d+)/.exec(v.text)[1])

test('frames: cut anywhere on the way in, whole and in order on the way out',{timeout:STUCK},async t=>{
  const v=watch(await fake(t).attach('t1@1700000000001',SIZE),{draws:false})
  await v.sees(';')
  assert.deepEqual(JSON.parse(/ (\{.*\});/.exec(v.text)[1]),{terminal:'t1',created_ms:1700000000001,...SIZE})
  v.text=''
  v.stream.resize(300,50);v.stream.resize(0,0);v.stream.writeAutomatic(Buffer.from('\x1b[1;1R'))
  v.stream.consumed(258);v.stream.consumed(0)
  const paste=Buffer.from(Array.from({length:30000},(_,i)=>'line '+i+' 貼上\r').join(''))
  v.stream.write(paste);v.type('|done')
  await v.sees('|done')
  assert.equal(v.text,'<3:2c013200><6:1b5b313b3152><1:02010000>'+paste.toString('latin1')+'|done')
  v.stream.detach();v.type('too late');v.stream.detach()
  assert.deepEqual(await v.ends(),{reason:'detached'})
  assert.ok(!v.text.includes('too late'))
})

test('flow: output stops at the window until it is reported as drawn',{timeout:STUCK},async t=>{
  const terminals=fake(t),slow=watch(await terminals.attach('t2@1',SIZE),{draws:false}),other=watch(await terminals.attach('t2@1',SIZE))
  assert.deepEqual(await other.ends(),{reason:'ended',exitCode:3});assert.equal(other.bytes,1000000)
  await quiet(slow);assert.equal(slow.bytes,WINDOW);assert.equal(slow.closed,null)
  slow.draws=true;slow.stream.consumed(slow.bytes)
  assert.deepEqual(await slow.ends(),{reason:'ended',exitCode:3});assert.equal(slow.bytes,1000000)
})

test('what comes before the handlers are set is kept, and the end comes last',{timeout:STUCK},async t=>{
  const stream=await fake(t).attach('t5@1',SIZE),seen=[]
  await sleep(200)
  stream.onClose(why=>seen.push(why));assert.deepEqual(seen,[])
  stream.onData(b=>seen.push(Buffer.from(b).toString()))
  assert.deepEqual(seen,['last words',{reason:'ended',signal:15}])
})

test('a refusal names its kind and leaves the others alone',{timeout:STUCK},async t=>{
  const terminals=fake(t),v=watch(await terminals.attach('t1@1',SIZE))
  await assert.rejects(terminals.attach('t3@1',SIZE),{kind:'not_found',message:'no such terminal'})
  for(const handle of ['t1','box/t1@1','t1@x','',undefined]) await assert.rejects(terminals.attach(handle,SIZE),/not a terminal handle/)
  await assert.rejects(terminals.attach('t1@1',{cols:0,rows:24}),/columns and rows/)
  v.type('still here');await v.sees('still here')
})

test('a handler that throws loses its own stream only',{timeout:STUCK},async t=>{
  const said=t.mock.method(console,'error',()=>{})
  const terminals=fake(t),v=watch(await terminals.attach('t1@1',SIZE)),bad=await terminals.attach('t1@1',SIZE)
  live.add(bad)
  let why;bad.onClose(x=>{why=x})
  await v.sees(';');await sleep(100)
  assert.throws(()=>bad.onData(()=>{throw Error('drawing failed')}),/drawing failed/) // what waited comes at once
  bad.write(Buffer.from('more'));await until(()=>why,'the bad stream to be let go')
  assert.deepEqual(why,{reason:'detached'});assert.equal(said.mock.callCount(),1)
  v.type('fine');await v.sees('fine')
})

test('the bridge dies: every stream is lost, and the next attach starts another',{timeout:STUCK},async t=>{
  const terminals=fake(t),a=watch(await terminals.attach('t1@1',SIZE)),b=watch(await terminals.attach('t1@1',SIZE)),killer=watch(await terminals.attach('t4@1',SIZE))
  await a.sees(';');await b.sees(';');assert.equal(pidOf(a),pidOf(b))
  killer.type('x')
  for(const v of [a,b,killer]) assert.deepEqual(await v.ends(),{reason:'lost'})
  a.type('nobody hears this');a.stream.resize(1,1);a.stream.consumed(1);a.stream.detach()
  const c=watch(await terminals.attach('t1@1',SIZE));await c.sees(';')
  assert.notEqual(pidOf(c),pidOf(a))
  // Killed from outside, and used again before the news of it can have come.
  process.kill(pidOf(c),'SIGKILL')
  const d=watch(await terminals.attach('t1@1',SIZE));await d.sees(';')
  assert.notEqual(pidOf(d),pidOf(c));assert.deepEqual(await c.ends(),{reason:'lost'})
})

test('a bridge that talks nonsense, or cannot start, is a loss and not a crash',{timeout:STUCK},async t=>{
  t.mock.method(console,'error',()=>{})
  const terminals=fake(t),v=watch(await terminals.attach('t6@1',SIZE))
  assert.deepEqual(await v.ends(),{reason:'lost'})
  const none=openTerminals({socket:'/nonexistent/core.sock',bridge:'/nonexistent/murcott-term'})
  await assert.rejects(none.attach('t1@1',SIZE),{kind:'bridge_lost'})
  await assert.rejects(none.list());await assert.rejects(none.create({cwd:'/',...SIZE}))
  await assert.rejects(none.create({cwd:'/',argv:['claude'],...SIZE}),/given as a path/)
  assert.equal((await none.inspect('t1@1')).alive,null)
})

test('without streams the bridge does not keep the host running, and ends with it',{timeout:STUCK},async t=>{
  const dir=folder(t),bridge=join(dir,'bridge'),script=`
    import {openTerminals} from ${JSON.stringify(new URL('../core/terminal/attach.mjs',import.meta.url).href)}
    const s=await openTerminals({socket:'/none',bridge:${JSON.stringify(bridge)}}).attach('t1@1',{cols:80,rows:24,history:0})
    let text='';s.onData(b=>{text+=Buffer.from(b);if(text.endsWith(';')) s.detach()})
    s.onClose(()=>console.log(text))`
  writeFileSync(bridge,`#!/bin/sh\nexec '${process.execPath}' '${here('./terminal-fixtures/fake-bridge.mjs')}' "$@"\n`);chmodSync(bridge,0o755)
  const out=await new Promise((yes,no)=>execFile(process.execPath,['--input-type=module','-e',script],{timeout:STUCK},(e,o)=>e ? no(e) : yes(o)))
  const pid=Number(/pid=(\d+)/.exec(out)[1])
  await until(()=>{try{process.kill(pid,0);return false}catch{return true}},'the bridge to end')
})

// --- against a disposable Core of its own, in a scratch folder with nothing of the user's environment

const core=process.env.MURCOTT_HERDR_CORE
function real(t) {
  const crate=here('../shell/term'),bridge=process.env.MURCOTT_TERM_BIN || join(crate,'target/debug/murcott-term')
  if(!process.env.MURCOTT_TERM_BIN) execFileSync('cargo',['build','--offline','--quiet'],{cwd:crate,stdio:'inherit'})
  const root=realpathSync(mkdtempSync('/tmp/mta-')),env={HOME:root+'/home',PATH:'/usr/bin:/bin:/usr/sbin:/sbin',SHELL:'/bin/sh',LANG:'en_US.UTF-8',TMPDIR:root+'/tmp',
    HC_SESSION:'t',XDG_RUNTIME_DIR:root+'/run',XDG_STATE_HOME:root+'/state',XDG_CONFIG_HOME:root+'/config'}
  for(const d of ['home','tmp','run','state','config']) mkdirSync(join(root,d),{mode:0o700})
  const server=what=>execFileSync(core,['server',what],{env,cwd:root,stdio:'ignore'})
  t.after(()=>{try{server('stop')}finally{rmSync(root,{recursive:true,force:true})}})
  server('start')
  const socket=join(root,'run/herdr-core/t.sock');assert.ok(existsSync(socket))
  const bridges=()=>spawnSync('/usr/bin/pgrep',['-P',String(process.pid),'-f',socket+' bridge$'],{encoding:'utf8'}).stdout.split('\n').filter(Boolean).map(Number)
  return {root,server,bridges,terminals:()=>openTerminals({socket,bridge})}
}
const rss=pid=>Number(spawnSync('/bin/ps',['-o','rss=','-p',String(pid)],{encoding:'utf8'}).stdout)
const SH={argv:['/bin/sh'],cols:80,rows:24}
// Marks are typed in two halves, so that the echo of the command never matches.
const say=(v,text)=>v.type(`printf 'EN%s\\n' "D:${text}:"\r`)

test('colours: new views open with them, the shown ones hear of a change once, and one still opening gets the last',{timeout:STUCK},async t=>{
  const terminals=fake(t),light={fg:'#2e3434',bg:'#ffffff',cursor:'#2e3434'},dark={fg:'#ffffff',bg:'#282c34'}
  const facts=c=>`<5:${Buffer.from(JSON.stringify(c)).toString('hex')}>`
  assert.equal(terminals.setDisplay(light),true)
  const v=watch(await terminals.attach('t1@1',SIZE),{draws:false})
  await v.sees(';');assert.deepEqual(JSON.parse(/ (\{.*\});/.exec(v.text)[1]).display,light)
  v.text='';const late=terminals.attach('t1@2',SIZE)
  terminals.setDisplay(dark);terminals.setDisplay({...dark});v.type('|done')
  await v.sees('|done');assert.equal(v.text,facts(dark)+'|done')
  const w=watch(await late,{draws:false});await w.sees(facts(dark))
})

test('real Core: create, type, resize, let go, come back to the same shell, kill',{skip:!core,timeout:STUCK},async t=>{
  const {root,terminals:start}=real(t),terminals=start()
  terminals.setDisplay({fg:'#2e3434',bg:'#ffffff'})
  const {handle}=await terminals.create({...SH,cwd:root,env:{MT_GIVEN:'given'},labels:{room:'r1'}})
  let v=watch(await terminals.attach(handle,SIZE))
  // The answer to "what is your background" comes back as typed bytes; `cat -v` shows them.
  const asks=()=>v.type("stty -icanon -echo;printf '\\033]11;?\\007';dd bs=1 count=24 2>/dev/null | cat -v;stty sane\r")
  asks();await v.sees('rgb:ffff/ffff/ffff')
  terminals.setDisplay({fg:'#ffffff',bg:'#282c34'});asks();await v.sees('rgb:2828/2c2c/3434')
  v.type('echo hi\n');await v.sees('\nhi\r\n')
  say(v,'$MT_GIVEN $PWD');await v.sees(`END:given ${root}:`)
  v.stream.resize(132,43);say(v,'$(stty size)');await v.sees('END:43 132:')
  v.type('kept=before\r');v.stream.detach();assert.deepEqual(await v.ends(),{reason:'detached'})
  assert.equal((await terminals.inspect(handle)).alive,true)

  // Another host, knowing nothing but the handle.
  const later=start();assert.deepEqual(await later.list(),[{handle,cwd:root,labels:{room:'r1'},alive:true}])
  v=watch(await later.attach(handle,{...SIZE,cols:132,rows:43}))
  await v.sees('END:43 132:') // the repaint has what was on the screen
  await later.print(handle,'\x1b[H\x1b[2J\x1b[3J');v.type('\r');v.stream.detach();await v.ends()
  v=watch(await later.attach(handle,{...SIZE,cols:132,rows:43}));say(v,'$kept again');await v.sees('END:before again:')
  assert.ok(!v.text.includes('43 132'),'what was cleared does not come back')
  say(v,'$kept');await v.sees('END:before:')
  const [address,created]=handle.split('@'),stranger=address+'@'+(Number(created)+1)
  await assert.rejects(later.attach(stranger,SIZE),{kind:'replaced'})
  assert.equal((await later.inspect(stranger)).alive,false);await later.kill(stranger)
  assert.equal((await later.inspect(handle)).alive,true,'killing a stranger must not hit this one')

  await later.kill(handle);const why=await v.ends();t.diagnostic('killed: '+JSON.stringify(why));assert.equal(why.reason,'ended')
  await later.kill(handle);await later.kill('t999@1');assert.equal((await later.inspect(handle)).alive,false)
  assert.deepEqual((await later.list()).map(x=>x.alive),[false])
  await assert.rejects(later.attach(handle,SIZE),{kind:'finished'})
})

test('real Core: without argv it is the login shell, and its exit code arrives',{skip:!core,timeout:STUCK},async t=>{
  const {root,terminals:start}=real(t),terminals=start(),had=process.env.SHELL
  t.after(()=>{if(had===undefined) delete process.env.SHELL;else process.env.SHELL=had})
  for(const [shell,want] of [['/bin/bash','/bin/bash -l'],[undefined,'/bin/zsh -l']]) {
    if(shell) process.env.SHELL=shell;else delete process.env.SHELL
    const {handle}=await terminals.create({cwd:root,cols:80,rows:24,labels:{}}),v=watch(await terminals.attach(handle,SIZE))
    await until(async()=>(await terminals.inspect(handle)).foreground?.argv?.join(' ')===want,'the shell '+want)
    v.type('exit 7\r');assert.deepEqual(await v.ends(),{reason:'ended',exitCode:7})
  }
})

test('real Core: a flood arrives whole when drawn, and stops at the window when not',{skip:!core,timeout:STUCK},async t=>{
  const {root,bridges,terminals:start}=real(t),terminals=start(),made=[]
  for(let i=0;i<2;i++) made.push((await terminals.create({...SH,cwd:root,labels:{}})).handle)
  const fast=watch(await terminals.attach(made[0],SIZE)),stuck=watch(await terminals.attach(made[1],SIZE))
  for(const v of [fast,stuck]) {v.type("PS1=; PS2=; set +o emacs; set +o vi; stty -echo -opost; printf 'QUI%s' ET\r");await v.sees('QUIET')}
  await quiet(fast);await quiet(stuck)
  assert.equal(bridges().length,1);const before=rss(bridges()[0])
  stuck.draws=false;let had=stuck.bytes
  stuck.type('yes | head -c 5000000\r')
  fast.text='';fast.type("yes | head -c 5000000; printf 'EN%s' D\r");await fast.sees('END')
  assert.equal(fast.text.length,5000003);assert.ok(/^(y\n)+END$/.test(fast.text))
  await quiet(stuck)
  t.diagnostic(`drawn: 5000000 of 5000000 bytes; not drawn: ${stuck.bytes-had}; the bridge had ${before} KiB, now ${rss(bridges()[0])}`)
  assert.ok(stuck.bytes-had<=WINDOW && stuck.bytes-had>WINDOW-32768)
  assert.ok(rss(bridges()[0])-before<32*1024,'the bridge must not hoard')
  // The stopped one goes on once it draws again. It missed more than 4 MiB, so the Core repaints.
  stuck.draws=true;stuck.stream.consumed(stuck.bytes-had);say(stuck,'back');await stuck.sees('END:back:')
})

test('real Core: two streams at once, and shells outlive a killed bridge',{skip:!core,timeout:STUCK},async t=>{
  const {root,bridges,terminals:start}=real(t),terminals=start(),names=['one','two']
  const made=await Promise.all(names.map(()=>terminals.create({...SH,cwd:root,labels:{}})))
  const join2=()=>Promise.all(made.map(async m=>watch(await terminals.attach(m.handle,SIZE))))
  let views=await join2();assert.equal(bridges().length,1,'one bridge for all')
  views.forEach((v,i)=>v.type(`me=${names[i]}; for i in 1 2 3 4 5 6 7 8 9; do echo $me-$i; done\r`))
  for(const [i,v] of views.entries()) {await v.sees(names[i]+'-9\r\n');assert.ok(!v.text.includes(names[1-i]+'-'))}
  const [old]=bridges();process.kill(old,'SIGKILL')
  for(const v of views) assert.deepEqual(await v.ends(),{reason:'lost'})
  for(const m of made) assert.equal((await terminals.inspect(m.handle)).alive,true)
  views=await join2();assert.notEqual(bridges()[0],old)
  for(const [i,v] of views.entries()) {say(v,'$me');await v.sees(`END:${names[i]}:`)}
  await terminals.kill(made[0].handle);assert.equal((await views[0].ends()).reason,'ended')
  say(views[1],'alone');await views[1].sees('END:alone:')
})

test('real Core: a restart of the Core loses the streams and not the shells',{skip:!core,timeout:STUCK},async t=>{
  const {root,server,bridges,terminals:start}=real(t),terminals=start()
  const {handle}=await terminals.create({...SH,cwd:root,labels:{}}),v=watch(await terminals.attach(handle,SIZE))
  v.type('kept=through\r');say(v,'set');await v.sees('END:set:')
  const [bridge]=bridges();server('restart');assert.deepEqual(await v.ends(),{reason:'lost'})
  const again=watch(await terminals.attach(handle,SIZE));say(again,'$kept');await again.sees('END:through:')
  assert.deepEqual(bridges(),[bridge],'the same bridge connected again')
})
