import { handTimer } from './patience.mjs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { realpathSync,mkdtempSync,mkdirSync,writeFileSync,readFileSync,rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join,relative,isAbsolute,dirname } from 'node:path'
import { plugins,settings } from '../core/plugins/host.mjs'
import { seatAdapters,bindN3Seat } from '../core/plugins/n3.mjs'
import { fixture as n3 } from './n3-fixture.mjs'
import { ENV_PREFIX } from '../mods/workbench/product.mjs'
const identity={role:'owner',actor:'owner',project:'p'}
const leb=n=>{let a=[];do{let v=n&127;n>>>=7;a.push(v|(n?128:0))}while(n);return a}
const pos=n=>{const a=leb(n);if(a.at(-1)&64){a[a.length-1]|=128;a.push(0)}return a}
const vec=a=>[...leb(a.length),...a]
const name=s=>vec([...Buffer.from(s)])
function wasm(r,mode) {
  const sec=(k,data)=>[k,...vec(data)],out=Buffer.from(JSON.stringify({version:1,result:r})+'\n')
  const code=[0,...(mode==='crash'?[0]:mode==='wait'?[3,64,12,0,11]:[]),65,...pos(out.length),11]
  return Buffer.from([0,97,115,109,1,0,0,0,...sec(1,[1,96,1,127,1,127]),
    ...sec(2,[1,...name('env'),...name('memory'),2,1,32,32]),
    ...sec(3,[1,0]),...sec(7,[1,...name('run'),0,0]),...sec(10,[1,...vec(code)]),
    ...sec(11,[1,0,65,...pos(1048576),11,...vec(out)])])
}
function temp(t) {
  const p=realpathSync(mkdtempSync(join(tmpdir(),'n8 host tests-')))
  t.after(()=>rmSync(p,{recursive:true,force:true}));return p
}
function install(dir,kind,bytes,exe='image.wasm',name=kind) {
  const path=join(dir,name);mkdirSync(path,{recursive:true,mode:0o700})
  writeFileSync(join(path,'plugin.json'),JSON.stringify({version:1,kind,name,permissions:[],executable:exe}))
  writeFileSync(join(path,exe),bytes)
}
test('six versioned interfaces run as separate synthetic subprocesses, malformed requests rejected',async t=>{
  const dir=temp(t),host=plugins({after:handTimer().after,exception:()=>{},project:'p',identity,roots:{builtin:dir}})
  const examples=[
    ['seat','dispatch',{seat:'s',ref:'r',packet:'abc',template:'review'},{acceptedBytes:3,candidate:'c'}],
    ['handoff','export',{assignment:'a',artifact:'pack'},{artifact:'pack'}],
    ['source','get',{ref:'r'},{original:'r'}],['confirm','prepare',{ref:'r'},{pending:'p'}],
    ['notify','notice',{ref:'e'},{seen:true}],
    ['routine','plan',{mandate:'m',event:'e',candidate:'c',line:'dev',actions:['run-check'],seats:['s'],lines:['dev']},
      {kind:'run-check',seat:'s',line:'dev'}]
  ]
  for(const [k,op,b,r] of examples){
    install(dir,k,wasm(r));host.install('builtin',k)
    assert.deepEqual(await host.call(k,k,op,b),r)
    assert.throws(()=>host.call(k,k,op,{...b,token:'never leave host'}))
  }
  assert.deepEqual(await host.call('handoff','handoff','import',{assignment:'a',artifact:'pack'}),{artifact:'pack'})
})
test('project exact-image approval, changed bytes re-prompt; crash/timeout confined and sanitized',async t=>{
  const p=join(temp(t),'p'),dir=join(p,'meta-harness','plugins'),faults=[],approvals=new Set(),time=handTimer()
  mkdirSync(dir,{recursive:true})
  const host=plugins({project:'p',identity,projectRoot:p,roots:{project:dir},ms:1000,after:time.after,
    approved:x=>approvals.has(x.hash),exception:x=>faults.push(x)})
  install(dir,'notify',wasm({seen:true}))
  assert.throws(()=>host.install('project','notify'),/CONFIRM/)
  const approve=plugins({exception:()=>{},project:'p',identity,roots:{builtin:dir}})
  approvals.add(approve.install('builtin','notify'));host.install('project','notify')
  install(dir,'notify',wasm({seen:true},'crash'))
  assert.throws(()=>host.install('project','notify'),/CONFIRM/)
  assert.deepEqual(await host.call('notify','notify','notice',{ref:'z'}),{seen:true}) // pinned OLD image only
  approvals.add(approve.install('builtin','notify'));host.install('project','notify')
  await assert.rejects(host.call('notify','notify','notice',{ref:'z'}),/PLUGIN_EXIT/)
  install(dir,'notify',wasm({seen:true},'wait'));approvals.add(approve.install('builtin','notify'));host.install('project','notify')
  const slow=host.call('notify','notify','notice',{ref:'z'});slow.catch(()=>{})
  assert.equal(time.ring(1000),1);await assert.rejects(slow,/PLUGIN_TIMEOUT/)
  assert.deepEqual(faults.map(x=>Object.keys(x).sort()),[['code','plugin','project'],['code','plugin','project']])
  install(dir,'notify',wasm({seen:true}));approvals.add(approve.install('builtin','notify'));host.install('project','notify')
  assert.deepEqual(await host.call('notify','notify','notice',{ref:'z'}),{seen:true})
})
test('AC-29: N3 delivery, custom template, candidate then scoped locally verified receipt; no bearer to guest',async t=>{
  const dir=temp(t),p=join(dir,'p'),q=join(dir,'q')
  mkdirSync(join(p,'meta-harness'),{recursive:true});mkdirSync(q)
  const local={seats:{dev:'demo',reviewer:'demo'},templates:{dev:'local',review:'independent local'}}
  writeFileSync(join(p,'meta-harness','n8.json'),JSON.stringify(local))
  const builtin={templates:{dev:'builtin',review:'stock'}}
  const cfg=settings({project:'p',identity,projectRoot:p,builtin,user:{templates:{dev:'user'}}})
  const other=settings({project:'q',identity:{...identity,project:'q'},projectRoot:q,builtin})
  assert.equal(cfg.templates.review,'independent local');assert.equal(other.templates.review,'stock')
  assert.equal(other.seats.dev,undefined);assert.equal(cfg.templates.dev,'local')
  // The OS may add exactly one numeric Darwin field *after* spawn with env:{}.
  // Don't normalize or remove anything in production, and don't whitelist all __CF_*.
  const fixed=[
    "let s='';for await(const c of process.stdin)s+=c;const f=JSON.parse(s);",
    "const systemField=/^(?:0x)?[a-f0-9]{1,8}:(?:0x)?[a-f0-9]{1,8}:(?:0x)?[a-f0-9]{1,8}$/i;",
    "if(!Object.entries(process.env).every(([k,v])=>process.platform==='darwin'&&k==='__CF_USER_TEXT_ENCODING'&&systemField.test(v)))process.exit(9);",
    "if(Object.keys(f).sort().join(',')!=='body,kind,op,product,project,version'||f.version!==1||f.kind!=='seat'||f.op!=='dispatch'||f.project!=='p')process.exit(10);",
    "if(Object.keys(f.body).sort().join(',')!=='packet,ref,seat,template'||s.includes('N8_PARENT_ONLY_SENTINEL'))process.exit(11);",
    "const templates={dev:'local',reviewer:'independent local'};if(f.body.template!==templates[f.body.seat]||!f.body.packet.includes('original words'))process.exit(12);",
    "console.log(JSON.stringify({version:1,result:{acceptedBytes:Buffer.byteLength(f.body.packet),candidate:'synthetic'}}));"
  ].join('')
  const plugdir=join(p,'meta-harness','plugins');install(plugdir,'seat','inert-test-image','sample','demo')
  const faults=[],order=[],evidencePath=join(dir,'verification fixture.txt')
  writeFileSync(evidencePath,'synthetic candidate\n')
  const host=plugins({after:handTimer().after,exception:x=>faults.push(x.code),project:'p',identity,projectRoot:p,roots:{project:plugdir},approved:()=>true,
    // Actual broker input must be empty on every platform. Test runs only this
    // fixed program; no manifest-derived process or shell command is used.
    nativeSandbox:({env,stdio})=>{
      assert.deepEqual(env,{})
      return spawn(process.execPath,['--input-type=module','-e',fixed],{cwd:dir,env,stdio})
    }})
  host.install('project','demo')
  let f
  const adapters=seatAdapters({project:'p',identity,config:cfg,host,bind:({project,task,seat,ref,env})=>{
    assert.equal(project,'p');assert.equal(task,'T')
    const review=ref==='review-d',expected=review?'reviewer':'dev'
    assert.equal(seat,expected);assert.equal(ref,review?'review-d':'d')
    const token=env[ENV_PREFIX+'_TOKEN']
    assert.ok(typeof token==='string'&&token!==f.owner)
    const post=(kind,rest)=>f.api('POST',f.base+'/events',{task,seat,job:review?'review-job':'j',gen:1,rev:1,kind,...rest},token)
    return {role:review?'review':'dev',async submit({candidate:cand}){
      await assert.rejects(f.api('GET',f.base+'/queues',undefined,token)) // guest is not owner
      if(!review)await post('candidate',{id:'from-seat',cand,ref,text:'synthetic'})
      const v=(await f.api('GET',f.base+'/events/from-seat',undefined,token)).event
      assert.equal(v.command.cand,cand)
      assert.equal(readFileSync(evidencePath,'utf8'),cand+' candidate\n')
      order.push(seat+':local-check')
      await post('receipt',{id:review?'review-verified':'verified',cand,work:'DONE',text:'fixture-check'})
    }}
  }})
  f=await n3(t,{adapters})
  const sock=relative(realpathSync(process.env.HOME), // the home own-home.mjs made for this process
    realpathSync(dirname(f.socket)))
  assert.ok(!sock.startsWith('..')&&!isAbsolute(sock)&&Buffer.byteLength(f.socket)<=100,
    'use the short socket directory in the fixture’s own home, not TMPDIR')
  await f.seed();await f.dev()
  const deliver=async(ref,seat)=>{
    try {return await f.deliver(ref,seat)}
    catch {assert.fail('N3 handoff failed for '+seat+'; plugin fault codes: '+JSON.stringify(faults)+
      '; local checks completed: '+JSON.stringify(order))}
  }
  await deliver('d','dev')
  await f.put('review-d','dispatch',{line:'review',job:'review-job',rev:1,gen:1,seat:'reviewer',role:'review',target:'synthetic'})
  await deliver('review-d','reviewer')
  assert.deepEqual(order,['dev:local-check','reviewer:local-check'])
  assert.deepEqual(faults,[])
  for(const [event,seat,job,line] of [['verified','dev','j','build'],['review-verified','reviewer','review-job','review']]){
    const r=(await f.api('GET',f.base+'/events/'+event)).event
    assert.equal(r.command.work,'DONE');assert.equal(r.command.cand,'synthetic')
    assert.equal(r.command.text,'fixture-check')
    assert.deepEqual(r.assignment,{project:'p',task:'T',seat,job,line})
  }
  assert.equal((await f.api('GET','/v1/seats')).result.routes instanceof Object,true)
  assert.throws(()=>adapters.deliver({identity:{actor:'owner'},ref:'d',seat:'dev',bytes:Buffer.alloc(0)}))
})
test('bound seat helper rechecks credential on each append and cannot invent verification',async()=>{
  const records=[],a={k:'job',p:'p',task:'T',seat:'s',ref:'d'};let live=true
  const eng={auth(k){assert.equal(k,'private');assert.ok(live);return a},route(_a,verb,_p,_q,c){
    if(verb==='GET')return {event:{command:{id:'d',kind:'dispatch',task:'T',seat:'s',role:'dev',gen:1,rev:1,job:'j'}}}
    records.push(c);return {inserted:true}
  }}
  const b={project:'p',task:'T',seat:'s',ref:'d',env:{[ENV_PREFIX+'_TOKEN']:'private'}}
  await bindN3Seat(()=>eng)(b).submit({candidate:'c'})
  assert.deepEqual(records.map(c=>c.kind),['candidate'])
  await assert.rejects(bindN3Seat(()=>eng,()=>{live=false;return {candidate:'c',outcome:'passed',evidence:'ok'}})(b).submit({candidate:'c'}))
  assert.ok(!records.some(c=>c.kind==='receipt'))
})
