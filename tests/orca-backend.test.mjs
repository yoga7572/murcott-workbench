import test from 'node:test'
import assert from 'node:assert/strict'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {join,isAbsolute} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {loadConfig} from '../core/app.mjs'

const override=process.env.ORCA_BACKEND_MODULE
if(override && !isAbsolute(override))throw Error('ORCA_BACKEND_MODULE must be absolute')
const {open}=await import(override?pathToFileURL(override).href:new URL('../core/terminal/orca.mjs',import.meta.url))
const label='11111111-2222-3333-4444-555555555555'
const bin=fileURLToPath(new URL('./fake-orca',import.meta.url))
function fixture(t) {
  const root=realpathSync(mkdtempSync('/tmp/orca-test-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const userData=join(root,'profile'),home=join(root,'home'),spool=join(root,'spool'),cwd=join(root,'repo')
  for(const d of [userData,home,spool,cwd])mkdirSync(d,{mode:0o700})
  const file=join(userData,'fake-state.json')
  const read=()=>JSON.parse(readFileSync(file,'utf8'))
  const set=(value)=>writeFileSync(file,JSON.stringify(value))
  set({mode:'normal',cwd,terminal:null,sendCalls:0})
  const options={socket:join(root,'unused.sock'),userData,home,bin,spool,timeoutMs:1500}
  const launch={argv:[process.execPath,'fake-seat'],cwd,env:{MURCOTT_TOKEN:"fixture ' secret",PATH:'/usr/bin:/bin'},label,name:'Seat'}
  return {root,options,spool,cwd,read,mode:mode=>set({...read(),mode}),backend:open(options),
    launch,again:()=>open(options)}
}
async function refuses(t,mode,notSent) {
  const x=fixture(t),h=await x.backend.create(x.launch)
  x.mode(mode)
  await assert.rejects(x.backend.send(h,'test input'),e=>{
    assert.equal(e.notSent===true,notSent,'definite no-effect classification')
    return true
  })
  return x.read().sendCalls
}
test('missing terminal is not sent',async t=>assert.equal(await refuses(t,'missing',true),0))
test('unreachable preflight is not sent',async t=>assert.equal(await refuses(t,'preflight-down',true),0))
test('synthetic blocked agent is not sent',async t=>assert.equal(await refuses(t,'blocked',true),0))
test('synthetic permission wait in terminal facts is not sent',async t=>assert.equal(await refuses(t,'permission',true),0))
test('closed terminal is not sent',async t=>assert.equal(await refuses(t,'closed',true),0))
test('stale handle after preflight is positively not sent',async t=>assert.equal(await refuses(t,'send-stale',true),1))
test('not writable after preflight is positively not sent',async t=>assert.equal(await refuses(t,'send-closed',true),1))
test('runtime unavailable with explicit no input is positively not sent',async t=>assert.equal(await refuses(t,'app-down',true),1))
test('runtime unavailable alone does not establish no input',async t=>assert.equal(await refuses(t,'ambiguous-down',false),1))
test('reported effects are not safe to retry',async t=>assert.equal(await refuses(t,'applied',false),1))
test('bad JSON after starting send is ambiguous',async t=>assert.equal(await refuses(t,'bad-json',false),1))
test('deadline after starting send is ambiguous',async t=>assert.equal(await refuses(t,'timeout',false),1))
test('lost create ACK is recovered by label without a second create',async t=>{
  const x=fixture(t);x.mode('create-lost')
  await assert.rejects(x.backend.create(x.launch))
  const found=await x.again().list(label)
  assert.equal(found.length,1)
  assert.equal(found[0].address,x.read().terminal.handle)
  assert.equal(found[0].label,label)
  assert.equal((await x.again().inspect(found[0])).alive,true)
  assert.deepEqual(readdirSync(x.spool),[])
})
test('launcher has mode 0600 and is removed on refusal',async t=>{
  const x=fixture(t);x.mode('create-fail')
  await assert.rejects(x.backend.create(x.launch))
  assert.equal(x.read().launcher.mode,0o600)
  assert.equal(existsSync(x.read().launcher.path),false,'failed create leaves no credential file')
})
test('synthetic agent transitions: reopening never invents a fresh zero turn',async t=>{
  const x=fixture(t),h=await x.backend.create(x.launch)
  x.mode('working');await x.backend.inspect(h)
  x.mode('normal');await x.backend.inspect(h)
  assert.equal((await x.again().inspect(h)).turn,null)
})
test('synthetic nonempty agent: input acceptance is not a confirmed provider turn',async t=>{
  const x=fixture(t),h=await x.backend.create(x.launch)
  assert.deepEqual(await x.backend.send(h,'test input'),{turn:null,started:null})
})
test('read and close use the same labelled terminal',async t=>{
  const x=fixture(t),h=await x.backend.create(x.launch)
  assert.equal((await x.backend.read(h)).text,'first\nsecond')
  assert.equal((await x.backend.close(h)).alive,false)
})
test('Orca config is explicit; existing Herdr config shape is preserved',t=>{
  const x=fixture(t),p=join(x.root,'app.json'),meta=join(x.root,'meta')
  mkdirSync(meta)
  const write=terminal=>writeFileSync(p,JSON.stringify({project:{id:'demo',repo:x.cwd,meta,checks:['node --test']},
    terminal,seats:[{id:'seat',name:'Seat',vendor:'test',command:[process.execPath]}]}))
  write({backend:'orca',userData:x.options.userData,home:x.options.home,bin})
  assert.deepEqual(loadConfig(x.root).terminal,{backend:'orca',socket:x.options.userData,
    userData:x.options.userData,home:x.options.home,bin})
  write({backend:'herdr',socket:x.options.socket})
  assert.deepEqual(loadConfig(x.root).terminal,{backend:'herdr',socket:x.options.socket})
  write({backend:'herdr',socket:x.options.socket,userData:x.options.userData})
  assert.throws(()=>loadConfig(x.root))
})

test('B1 asynchronous pre-spawn EAGAIN/EMFILE/ENFILE are definitely not sent',async t=>{
  const {execFile}=await import('node:child_process'), {EventEmitter}=await import('node:events')
  const x=fixture(t),h=await x.backend.create(x.launch)
  for(const code of ['EAGAIN','EMFILE','ENFILE']) {
    const backend=open({...x.options,runFile:(bin,args,options,callback)=>{
      if(args[0]!=='terminal' || args[1]!=='send') return execFile(bin,args,options,callback)
      const child=new EventEmitter()
      queueMicrotask(()=>callback(Object.assign(Error(code),{code}),''))
      return child
    }})
    await assert.rejects(backend.send(h,'input'),e=>e.notSent===true)
  }
  assert.equal(x.read().sendCalls,0)
})
test('B2 reopen removes only aged private unused UUID launchers',async t=>{
  const {utimesSync,symlinkSync}=await import('node:fs')
  const x=fixture(t),h=await x.backend.create(x.launch)
  const old=join(x.spool,'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.sh')
  const live=join(x.spool,h.label+'.sh')
  const fresh=join(x.spool,'bbbbbbbb-bbbb-cccc-dddd-eeeeeeeeeeee.sh')
  const other=join(x.spool,'notes.sh')
  for(const f of [old,live,fresh,other])writeFileSync(f,'fixture',{mode:0o600})
  const past=new Date(Date.now()-48*60*60*1000)
  for(const f of [old,live,other])utimesSync(f,past,past)
  const link=join(x.spool,'cccccccc-bbbb-cccc-dddd-eeeeeeeeeeee.sh')
  symlinkSync(other,link)
  await x.again().list()
  assert.equal(existsSync(old),false)
  for(const f of [live,fresh,other,link])assert.equal(existsSync(f),true)
})

test('B4 recorded empty agent list plus tui-idle timeout yields idle false',async t=>{
  const x=fixture(t),h=await x.backend.create(x.launch)
  x.mode('no-agent')
  assert.equal((await x.backend.inspect(h)).idle,false)
})
test('a leftover launcher that cannot be removed does not stop the backend',async t=>{
  const {chmodSync,utimesSync}=await import('node:fs'), {execFileSync}=await import('node:child_process')
  const x=fixture(t), past=new Date(Date.now()-48*60*60*1000)
  const [stuck,old]=['aaaaaaaa','bbbbbbbb'].map(s=>join(x.spool,s+'-bbbb-cccc-dddd-eeeeeeeeeeee.sh'))
  for(const f of [stuck,old]) {writeFileSync(f,'fixture',{mode:0o600});utimesSync(f,past,past)}
  const mac=process.platform==='darwin' // one file can be held there; elsewhere the whole directory is
  mac ? execFileSync('/usr/bin/chflags',['uchg',stuck]) : chmodSync(x.spool,0o500)
  try {
    const backend=x.again();assert.deepEqual(await backend.list(),[])
    if(!mac) chmodSync(x.spool,0o700)
    const h=await backend.create(x.launch)
    assert.equal((await backend.inspect(h)).alive,true);await backend.send(h,'test input')
    assert.equal(x.read().sendCalls,1);assert.equal(existsSync(stuck),true)
    if(mac) assert.equal(existsSync(old),false,'the others are still removed')
  } finally {mac ? execFileSync('/usr/bin/chflags',['nouchg',stuck]) : chmodSync(x.spool,0o700)}
})
test('a spool that others can read is still refused',async t=>{
  const {chmodSync}=await import('node:fs'), x=fixture(t)
  chmodSync(x.spool,0o755);assert.throws(x.again,/private Orca launcher directory required/)
})
