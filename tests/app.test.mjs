import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdirSync,readFileSync,readdirSync,rmSync,symlinkSync,writeFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fixture } from './n3-fixture.mjs'
import { openSessions } from '../core/ui/session.mjs'
import { boot,call,gitIn,project,seat,ASK,DONE } from './app-fixture.mjs'

const sample=n=>JSON.parse(readFileSync(new URL('./ui-v1/'+n+'.json',import.meta.url),'utf8'))
const shape=o=>Object.keys(o).sort()
const task=(ui,id='T1')=>ui.post('/ui/tasks',{id,title:'入口無聲失敗',text:ASK,acceptance:DONE})

test('sign in once, then read state and task in the frozen shape',async t=>{
  const {app,ui}=await boot(t)
  assert.match(ui.login.headers['set-cookie'][0],/HttpOnly; SameSite=Strict/)
  const again=await call(app.origin,'POST','/ui/login',{body:{code:app.url.split('#code=')[1]}})
  assert.equal(again.status,401);assert.equal(again.json.code,'bad_code')
  await task(ui)
  const state=await ui.get('/ui/state'), want=sample('state')
  assert.deepEqual(shape(state),shape(want))
  for(const k of ['project','worktrees']) assert.deepEqual(shape(state[k]),shape(want[k]))
  assert.deepEqual([state.setup,state.worktrees],[[],{used:0,max:5,held:[]}])
  assert.deepEqual(shape(state.seats[0]),shape(want.seats[0]));assert.deepEqual(shape(state.tasks[0]),shape(want.tasks[0]))
  assert.deepEqual(state.tasks,[{id:'T1',title:'入口無聲失敗',stage:'todo',needsMe:false}])
  const v=await ui.get('/ui/tasks/T1'), like=sample('task')
  assert.deepEqual(shape(v),shape(like));assert.deepEqual(v.task,{id:'T1',title:'入口無聲失敗',acceptance:DONE})
  assert.deepEqual(v.cards.map(c=>[c.type,c.by,c.text]),[['message','owner',ASK],['rule','owner',DONE]])
  for(const c of v.cards) assert.deepEqual(shape(c),shape(like.cards.find(x=>x.type===c.type)))
  assert.match(v.cards[0].at,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/)
})

test('a signed-in client adds a device; a stranger, an old code and a wrong origin cannot',async t=>{
  const {app,ui,p}=await boot(t), login=code=>call(app.origin,'POST','/ui/login',{body:{code}})
  assert.equal((await call(app.origin,'POST','/ui/pair',{body:{}})).status,401)
  assert.equal((await ui.raw('POST','/ui/pair',{body:{},headers:{Origin:'http://evil.example'}})).status,403)
  const r=await ui.post('/ui/pair',{}), code=r.url.split('#code=')[1]
  assert.ok(r.url.startsWith(app.origin+'/#code='))
  const phone=await login(code);assert.equal(phone.status,200)
  assert.equal((await login(code)).status,401)
  const cookie=phone.headers['set-cookie'][0].split(';')[0]
  assert.equal((await call(app.origin,'GET','/ui/state',{cookie})).status,200)
  assert.equal((await ui.raw('GET','/ui/state')).status,200) // the first device stays signed in
  const files=readdirSync(p.data,{recursive:true,withFileTypes:true}).filter(e=>e.isFile())
  for(const f of files) assert.ok(!readFileSync(join(f.parentPath,f.name)).includes(code),f.name)
})
test('a device code expires after five minutes, the printed one does not',()=>{
  let now=0;const s=openSessions({clock:()=>now}), late=s.invite(), good=s.invite()
  now=5*60000-1;assert.ok(s.login(good.code))
  now=5*60000;assert.equal(s.login(late.code),null)
  now=1e12;assert.ok(s.login(s.code))
})

async function opened(x,id='d1',body={seat:'claude',role:'dev'}) {
  await x.ui.post('/ui/tasks/T1/dispatch',{id,...body})
  await x.ui.post('/ui/dispatch/'+id+'/open',{id:id+'-open'})
  const term=x.backend.terminals.at(-1);term.status='idle'
  await until(async()=>(await card(x,id)).actions.includes('send'))
  return term
}
const card=async(x,id)=>(await x.ui.get('/ui/tasks/T1')).cards.find(c=>c.id===id)
async function until(f) {
  for(let i=0;i<100;i++) {if(await f()) return;await new Promise(r=>setTimeout(r,60))}
  assert.fail('condition not reached: '+f)
}
async function delivered(x,id,change) {
  const term=await opened(x,id);await x.ui.post('/ui/dispatch/'+id+'/send',{id:id+'-send'})
  const git=gitIn(term.cwd,x.p.home);change(term.cwd);git('add','-A');git('commit','-qm','work '+id)
  for(const [args,input] of [[['candidate','改為比對真實路徑']],[['receipt','--done'],'tests 4 pass 4 fail 0\n']]) {
    const r=await seat(term,args,input);assert.equal(r.code,0,r.err)
  }
  term.status='idle';return {term,cand:git('rev-parse','HEAD')} // it said its last words
}
const edit=cwd=>{
  writeFileSync(join(cwd,'entry.mjs'),'one\nTWO\nthree\n');rmSync(join(cwd,'old.txt'))
  writeFileSync(join(cwd,'新 檔.txt'),'+a\n-b\n');writeFileSync(join(cwd,'圖.png'),Buffer.from([0,1,2,0,255]))
}

test('request to verdict: dispatch, trust pause, packet, candidate, diff, return, redo, accept',async t=>{
  const x=await boot(t), {ui,p}=x
  await task(ui)
  assert.deepEqual(await ui.post('/ui/tasks/T1/dispatch',{id:'d1',seat:'claude',role:'dev'}),{protocol:1,dispatch:'d1'})
  assert.deepEqual((({stage,actions,gen})=>({stage,actions,gen}))(await card(x,'d1')),{stage:'pending',actions:['open'],gen:1})
  await ui.post('/ui/dispatch/d1/open',{id:'o1'})
  // The CLI shows its trust question first: nothing may be typed into it.
  let c=await card(x,'d1');assert.equal(c.stage,'opened');assert.deepEqual(c.actions,[]);assert.equal(c.fault,'not_ready')
  await assert.rejects(ui.post('/ui/dispatch/d1/send',{id:'s0'}),{status:409,code:'not_idle'})
  const term=x.backend.terminals[0];assert.equal(term.typed.length,0)
  term.status='idle';await until(async()=>(await card(x,'d1')).actions.includes('send'))
  await ui.post('/ui/dispatch/d1/send',{id:'s1'})
  assert.equal(term.typed.length,1);assert.equal((await card(x,'d1')).stage,'sent')
  const packet=readFileSync(JSON.parse(/Task packet: ("[^"]+")/.exec(term.typed[0])[1]),'utf8')
  assert.ok(packet.includes(ASK) && packet.includes(DONE) && packet.includes(term.cwd))
  assert.equal((await seat(term,['packet'])).out,packet)
  term.turn++;term.status='done';await until(async()=>(await card(x,'d1')).stage==='ended')

  const git=gitIn(term.cwd,p.home);edit(term.cwd);git('add','-A');git('commit','-qm','work')
  const cand=git('rev-parse','HEAD')
  assert.equal((await seat(term,['candidate','改為比對真實路徑'])).code,0)
  assert.deepEqual((await card(x,'d1')).stage,'ended')
  assert.equal((await seat(term,['receipt','--done'],'tests 4 pass 4 fail 0\n')).code,0)
  const cards=(await ui.get('/ui/tasks/T1')).cards, k=cards.find(c=>c.type==='candidate')
  assert.equal(cards.find(c=>c.id==='d1').stage,'received')
  assert.deepEqual((({cand,base,seat,files,adds,dels,dirty,note,receipt,verdict,actions})=>
    ({cand,base,seat,files,adds,dels,dirty,note,receipt,verdict,actions}))(k),
    {cand,base:p.base,seat:'claude',files:4,adds:3,dels:2,dirty:false,note:'改為比對真實路徑',
      receipt:{work:'DONE',text:'tests 4 pass 4 fail 0\n'},verdict:null,actions:['counter','PASS','FAIL','check']})
  for(const key of shape(sample('task').cards.find(c=>c.type==='candidate'))) assert.ok(Object.hasOwn(k,key),key)
  let s=await ui.get('/ui/state')
  assert.deepEqual(s.queues.decide,[{task:'T1',ref:k.id,kind:'candidate',text:null}]);assert.equal(s.tasks[0].stage,'deciding')
  assert.equal(s.seats[0].state,'received');assert.equal(s.seats[1].state,'idle')

  const d=await ui.get('/ui/tasks/T1/diff?cand='+cand), by=Object.fromEntries(d.files.map(f=>[f.path,f]))
  assert.deepEqual([d.base,d.cand,d.truncated],[p.base,cand,false])
  assert.deepEqual(by['entry.mjs'].hunks[0].lines,[{k:' ',o:1,n:1,t:'one'},{k:'-',o:2,n:null,t:'two'},
    {k:'+',o:null,n:2,t:'TWO'},{k:' ',o:3,n:3,t:'three'}])
  assert.deepEqual(by['新 檔.txt'].hunks[0].lines,[{k:'+',o:null,n:1,t:'+a'},{k:'+',o:null,n:2,t:'-b'}])
  assert.equal(by['新 檔.txt'].status,'A');assert.equal(by['old.txt'].status,'D')
  assert.deepEqual(by['圖.png'],{path:'圖.png',status:'A',adds:null,dels:null,binary:true,hunks:[]})
  // The diff is of the commit, not of whatever the checkout holds now.
  writeFileSync(join(term.cwd,'entry.mjs'),'later\n')
  assert.deepEqual(await ui.get('/ui/tasks/T1/diff?cand='+cand),d)

  await ui.post('/ui/tasks/T1/counter',{id:'x1',cand,text:'預設暫存目錄下仍有失敗',path:'entry.mjs',line:2})
  const x1=await card(x,'x1');assert.deepEqual([x1.text,x1.path,x1.line,x1.open],['預設暫存目錄下仍有失敗','entry.mjs',2,true])
  await assert.rejects(ui.post('/ui/tasks/T1/judge',{id:'j0',cand,verdict:'PASS',text:'',seen:[],judged:null}),{status:409,code:'stale'})
  assert.equal((await ui.get('/ui/tasks/T1')).cards.find(c=>c.type==='candidate').verdict,null)
  await assert.rejects(ui.post('/ui/tasks/T1/judge',{id:'j0',cand,verdict:'FAIL',text:' ',seen:['x1'],judged:null}),{status:400})
  assert.equal((await ui.post('/ui/tasks/T1/judge',{id:'j1',cand,verdict:'FAIL',text:'第二行還是錯的',seen:['x1'],judged:null})).unsigned,true)
  s=await ui.get('/ui/state');assert.equal(s.tasks[0].stage,'returned');assert.deepEqual(s.queues.decide,[])

  // The same line goes on in the same working copy, with what was left in it.
  const redo=await delivered(x,'d2',cwd=>{
    assert.equal(cwd,term.cwd);assert.equal(git('rev-parse','HEAD'),cand,'redo starts from the returned candidate')
    assert.equal(readFileSync(join(cwd,'entry.mjs'),'utf8'),'later\n')
    writeFileSync(join(cwd,'entry.mjs'),'one\n2\nthree\n')
  })
  assert.ok(readFileSync(JSON.parse(/Task packet: ("[^"]+")/.exec(redo.term.typed[0])[1]),'utf8').includes('第二行還是錯的'))
  const whole=await ui.get('/ui/tasks/T1/diff?cand='+redo.cand);assert.equal(whole.base,p.base,'whole change, not the last round')
  await ui.post('/ui/tasks/T1/judge',{id:'j2',cand:redo.cand,verdict:'PASS',text:'',seen:[],judged:null})
  s=await ui.get('/ui/state');assert.deepEqual(s.tasks[0],{id:'T1',title:'入口無聲失敗',stage:'accepted',needsMe:false})
  assert.equal(p.git('rev-parse','main'),p.base,'accepting merges nothing')
})

test('a lost connection before sending leaves the same dispatch usable',async t=>{
  const x=await boot(t);await task(x.ui)
  await x.ui.post('/ui/tasks/T1/dispatch',{id:'d1',seat:'claude',role:'dev'})
  x.backend.mode.create='refused'
  await assert.rejects(x.ui.post('/ui/dispatch/d1/open',{id:'o'}),{status:409,code:'open_failed'})
  const c=await card(x,'d1');assert.equal(c.stage,'pending');assert.equal(c.fault,'open_failed');assert.deepEqual(c.actions,['open'])
  x.backend.mode.create=null
  await x.ui.post('/ui/dispatch/d1/open',{id:'o'})
  x.backend.terminals[0].status='idle';await until(async()=>(await card(x,'d1')).actions.includes('send'))
  x.backend.mode.send='refused'
  await assert.rejects(x.ui.post('/ui/dispatch/d1/send',{id:'s'}),{status:409,code:'not_sent'})
  assert.deepEqual((await card(x,'d1')).actions,['send'])
  x.backend.mode.send=null
  await x.ui.post('/ui/dispatch/d1/send',{id:'s'})
  assert.equal(x.backend.terminals.length,1);assert.equal(x.backend.terminals[0].typed.length,1)
  assert.equal(readdirSync(x.p.trees).length,1);assert.equal((await card(x,'d1')).stage,'sent')
})
test('an unknown send is reported and never repeated; dispatching again still works',async t=>{
  const x=await boot(t);await task(x.ui);const term=await opened(x)
  x.backend.mode.send='ack-lost'
  await assert.rejects(x.ui.post('/ui/dispatch/d1/send',{id:'s'}),{status:409,code:'send_unknown'})
  x.backend.mode.send=null
  const c=await card(x,'d1');assert.deepEqual([c.stage,c.fault],['fault','send_unknown']);assert.deepEqual(c.actions,[])
  await assert.rejects(x.ui.post('/ui/dispatch/d1/send',{id:'s'}),{code:'already_sent'});assert.equal(term.typed.length,1)
  assert.ok((await x.ui.get('/ui/state')).queues.anomalies.some(a=>a.ref==='d1' && a.kind==='delivery'))
  await x.ui.post('/ui/tasks/T1/dispatch',{id:'d2',seat:'codex',role:'dev'})
  assert.equal((await card(x,'d1')).stage,'replaced');assert.equal((await card(x,'d2')).stage,'pending')
})

test('every write is refused from another origin, without a session, or with a reused id',async t=>{
  const x=await boot(t), {app,ui}=x;await task(ui)
  const paths=['/ui/tasks','/ui/tasks/T1/say','/ui/tasks/T1/dispatch','/ui/dispatch/d1/open','/ui/dispatch/d1/send','/ui/dispatch/d1/release',
    '/ui/tasks/T1/counter','/ui/tasks/T1/judge','/ui/tasks/T1/check','/ui/settings','/ui/start']
  for(const path of [...paths,'/ui/login']) for(const Origin of ['http://evil.example','null',app.origin.replace('127.0.0.1','localhost')]) {
    const r=await ui.raw('POST',path,{body:{id:'z',code:'x'},headers:{Origin}})
    assert.equal(r.status,403,path);assert.equal(r.json.code,'bad_origin')
  }
  for(const path of paths) assert.equal((await call(app.origin,'POST',path,{body:{id:'z'}})).status,401)
  for(const path of ['/ui/state','/ui/tasks/T1','/ui/tasks/T1/diff?cand=x','/ui/tasks/T1/terminal?dispatch=d1','/ui/tasks/T1/activity?dispatch=d1','/ui/search?q=x',
    '/ui/docs','/ui/events']) assert.equal((await call(app.origin,'GET',path)).status,401,path)
  assert.equal((await ui.raw('POST','/ui/tasks',{body:'{}',headers:{'Content-Type':'text/plain'}})).status,415)
  assert.equal((await ui.raw('GET','/ui/state',{headers:{Host:'evil.example'}})).status,421)
  assert.equal((await ui.raw('GET','/v1/projects')).status,401,'the page session is no bearer')

  const say={id:'m1',text:'先看入口',to:'claude',mode:'main'}, first=await ui.post('/ui/tasks/T1/say',say)
  assert.deepEqual(await ui.post('/ui/tasks/T1/say',say),first)
  await assert.rejects(ui.post('/ui/tasks/T1/say',{...say,text:'別的'}),{status:409,code:'id_conflict'})
  assert.equal((await ui.get('/ui/tasks/T1')).cards.filter(c=>c.text==='先看入口').length,1)
  assert.deepEqual((({to,mode,delivery})=>({to,mode,delivery}))(await card(x,'m1')),{to:'claude',mode:'main',delivery:'none'})
  const d={id:'d1',seat:'claude',role:'dev'}
  assert.deepEqual(await Promise.all([ui.post('/ui/tasks/T1/dispatch',d),ui.post('/ui/tasks/T1/dispatch',d)]),
    Array(2).fill({protocol:1,dispatch:'d1'}))
  assert.equal((await ui.get('/ui/tasks/T1')).cards.filter(c=>c.type==='dispatch').length,1)
  for(const body of [{id:'bad id',title:'t',text:'t',acceptance:'a'},{id:'n',title:'t'},{id:'n',title:'t',text:'t',acceptance:' '},{id:'n',title:'t',text:'t',acceptance:'a',actor:'x'}])
    assert.equal((await ui.raw('POST','/ui/tasks',{body})).status,400)
  assert.equal((await ui.raw('GET','/ui/tasks/none')).status,404)
})

test('review: never the author or the same vendor; findings survive another reviewer',async t=>{
  const x=await boot(t);await task(x.ui);const {cand}=await delivered(x,'d1',edit)
  const ask=(id,seat)=>x.ui.post('/ui/tasks/T1/dispatch',{id,seat,role:'review',target:cand})
  await assert.rejects(ask('q1','claude'),{status:409,code:'same_seat'})
  await assert.rejects(ask('q2','claude2'),{status:409,code:'same_vendor'})
  const term=await opened(x,'q3',{seat:'codex',role:'review',target:cand})
  await x.ui.post('/ui/dispatch/q3/send',{id:'q3-send'})
  assert.equal(readFileSync(join(term.cwd,'entry.mjs'),'utf8'),'one\nTWO\nthree\n')
  assert.equal((await seat(term,['counter','輸入 123 仍失敗'])).code,0)
  const k=(await x.ui.get('/ui/tasks/T1')).cards.find(c=>c.type==='candidate');assert.equal(k.counters.length,1)
  await assert.rejects(x.ui.post('/ui/tasks/T1/judge',{id:'j',cand,verdict:'PASS',text:'ok',seen:[],judged:null}),{code:'stale'})
  await ask('q4','codex')
  assert.equal((await x.ui.get('/ui/tasks/T1')).cards.find(c=>c.id===k.counters[0]).open,true)
  await assert.rejects(x.ui.post('/ui/tasks/T1/judge',{id:'j',cand,verdict:'PASS',text:'ok',seen:[],judged:null}),{code:'stale'})
  await x.ui.post('/ui/tasks/T1/judge',{id:'j',cand,verdict:'PASS',text:'ok',seen:k.counters,judged:null})
})

test('restart rebuilds the cards and finds running programs again without starting or typing anything',async t=>{
  const x=await boot(t);await task(x.ui);const {cand}=await delivered(x,'d1',edit)
  await x.ui.post('/ui/tasks/T1/judge',{id:'j1',cand,verdict:'FAIL',text:'重做',seen:[],judged:null})
  const term=await opened(x,'d2'), before=(await x.ui.get('/ui/tasks/T1')).cards, old=x.ui.cookie
  await x.restart()
  assert.equal((await call(x.app.origin,'GET','/ui/state',{cookie:old})).status,401)
  const after=(await x.ui.get('/ui/tasks/T1')).cards, rest=l=>l.filter(c=>c.id!=='d2')
  assert.deepEqual(rest(after),rest(before))
  assert.deepEqual((({stage,actions})=>({stage,actions}))(after.find(c=>c.id==='d2')),{stage:'opened',actions:['send']})
  assert.equal(x.backend.terminals.length,2,'reattached, no second program');assert.deepEqual((await card(x,'d2')).actions,['send'])
  await x.ui.post('/ui/dispatch/d2/send',{id:'s2'});assert.equal(term.typed.length,1)
  await x.restart();assert.equal((await card(x,'d2')).stage,'sent')
  term.turn++;term.status='done';await until(async()=>(await card(x,'d2')).stage==='ended')
  x.backend.mode.down=true;await x.restart();assert.deepEqual([(await card(x,'d2')).stage,(await card(x,'d2')).fault],['unknown','terminal_unreachable'])
  x.backend.mode.down=false;await until(async()=>(await card(x,'d2')).stage==='ended')
  assert.equal(x.backend.terminals.length,2);assert.equal(term.typed.length,1)
  assert.equal((await seat(term,['say','我還在'])).code,0,'the seat credential outlives the host')
})

test('a full worktree parent refuses the dispatch and removes nothing',async t=>{
  const x=await boot(t,{max:1});await task(x.ui);await opened(x)
  await task(x.ui,'T2')
  await assert.rejects(x.ui.post('/ui/tasks/T2/dispatch',{id:'d2',seat:'claude',role:'dev'}),{status:409,code:'worktree_limit',error:/1 of 1/})
  assert.equal(readdirSync(x.p.trees).length,1);assert.equal((await card(x,'d1')).stage,'opened')
})

test('the owner has no credential on disk or in a seat',async t=>{
  const x=await boot(t);await task(x.ui);const term=await opened(x)
  const code=x.app.url.split('#code=')[1], session=x.ui.cookie.split('=')[1]
  for(const f of readdirSync(x.p.data,{recursive:true,withFileTypes:true}).filter(e=>e.isFile())) {
    assert.doesNotMatch(f.name,/^owner-/)
    const raw=readFileSync(join(f.parentPath,f.name),'latin1');assert.ok(!raw.includes(code) && !raw.includes(session),f.name)
  }
  const env=JSON.stringify(term.env);assert.ok(!env.includes(code) && !env.includes(session))
  const token=term.env.MURCOTT_TOKEN
  for(const h of [{Authorization:'Bearer '+token},{Cookie:'murcott_session='+token}])
    assert.equal((await call(x.app.origin,'GET','/ui/state',{headers:h})).status,401)
})

test('search, documents, terminal, events and page files',async t=>{
  const x=await boot(t), {ui,p,app}=x;await task(ui);await opened(x);await ui.post('/ui/dispatch/d1/send',{id:'s'})
  const s=await ui.get('/ui/search?q='+encodeURIComponent('符號連結')+'&scope=project')
  assert.deepEqual(shape(s),shape(sample('search')));assert.deepEqual(s.hits.map(h=>[h.source,h.ref]),[['message','T1'],['doc','README.md:2']])
  assert.deepEqual((await ui.get('/ui/search?q=TWO')).hits.map(h=>[h.source,h.ref,h.text]),[['code','entry.mjs:2','two']])
  assert.equal((await ui.get('/ui/search?q=')).total,0)
  const docs=await ui.get('/ui/docs');assert.deepEqual(shape(docs),shape(sample('docs')))
  assert.deepEqual([docs.files,docs.path],[['README.md','prd/current.md'],'README.md'])
  assert.equal((await ui.get('/ui/docs?path=prd/current.md')).text,'# 需求\n')
  for(const bad of ['../repo/entry.mjs','/etc/passwd','.git/config']) assert.equal((await ui.raw('GET','/ui/docs?path='+encodeURIComponent(bad))).status,404)
  const term=await ui.get('/ui/tasks/T1/terminal?dispatch=d1');assert.deepEqual(shape(term),shape(sample('terminal')))
  assert.equal(term.state,'live');assert.ok(!JSON.stringify(term.lines).includes('abcdef123456'))

  const frames=[], req=http.get(app.origin+'/ui/events',{headers:{Cookie:ui.cookie}},res=>res.on('data',d=>
    frames.push(...String(d).split('\n').filter(l=>l.startsWith('data: ')).map(l=>JSON.parse(l.slice(6)).rev))))
  t.after(()=>req.destroy());req.on('error',()=>{})
  await until(()=>frames.length===1);await ui.post('/ui/tasks/T1/say',{id:'m9',text:'看一下',to:null,mode:'aside'})
  await until(()=>frames.length>1);assert.ok(frames.at(-1)>frames[0])

  writeFileSync(join(p.web,'app.js'),'1');symlinkSync(join(p.data,'app.json'),join(p.web,'leak.json'))
  const page=await call(app.origin,'GET','/');assert.equal(page.status,200);assert.match(page.headers['content-security-policy'],/default-src 'self'/)
  assert.equal((await call(app.origin,'GET','/app.js')).headers['content-type'],'text/javascript; charset=utf-8')
  for(const bad of ['/../data/app.json','/%2e%2e/data/app.json','/..%2fdata%2fapp.json','/leak.json','/.hidden','/none.js'])
    assert.equal((await call(app.origin,'GET',bad)).status,404,bad)
})
test('a very large change is cut and says so',async t=>{
  const x=await boot(t);await task(x.ui)
  const {cand}=await delivered(x,'d1',cwd=>writeFileSync(join(cwd,'big.txt'),'x\n'.repeat(9000)))
  const d=await x.ui.get('/ui/tasks/T1/diff?cand='+cand)
  assert.equal(d.truncated,true);assert.equal(d.files[0].adds,9000);assert.equal(d.files[0].hunks[0].lines.length,6000)
})

test('the host answers in codes: no interface text in any language but the data people wrote',async t=>{
  const x=await boot(t), {ui,p}=x, seen=[];
  writeFileSync(join(p.meta,'README.md'),'# Notes\n');writeFileSync(join(p.meta,'prd','current.md'),'# Plan\n')
  const go=async(m,path,body)=>{const r=await ui.raw(m,path,{body});seen.push(path+' '+r.text);return r.json}
  await go('POST','/ui/tasks',{id:'T1',title:'Entry',text:'fix the entry',acceptance:'all four pass'})
  await go('POST','/ui/tasks/T1/dispatch',{id:'d1',seat:'claude',role:'dev'})
  await go('POST','/ui/dispatch/d1/open',{id:'o'});await go('POST','/ui/dispatch/d1/send',{id:'s'})
  const term=x.backend.terminals[0];term.status='idle';await until(async()=>(await card(x,'d1')).actions.includes('send'))
  await go('POST','/ui/dispatch/d1/send',{id:'s'});await go('POST','/ui/dispatch/d1/send',{id:'s2'})
  await go('GET','/ui/tasks/T1/terminal?dispatch=d1')
  const git=gitIn(term.cwd,p.home);writeFileSync(join(term.cwd,'entry.mjs'),'x\n');git('add','-A');git('commit','-qm','w')
  await seat(term,['candidate','note']);await seat(term,['ask','which one?']);await go('GET','/ui/state')
  await seat(term,['receipt','--done'],'ok\n');const cand=git('rev-parse','HEAD')
  await go('POST','/ui/tasks/T1/counter',{id:'c',cand,text:'still fails',path:'entry.mjs',line:1})
  await go('GET','/ui/state');await go('GET','/ui/tasks/T1/diff?cand='+cand);await go('GET','/ui/tasks/T1/diff?cand=none')
  await go('POST','/ui/tasks/T1/judge',{id:'j',cand,verdict:'PASS',text:'',seen:[],judged:null})
  await go('POST','/ui/tasks/T1/judge',{id:'j',cand,verdict:'FAIL',text:'',seen:['c'],judged:null})
  await go('POST','/ui/tasks/T1/judge',{id:'j',cand,verdict:'PASS',text:'',seen:['c'],judged:null})
  for(const path of ['/ui/state','/ui/tasks/T1','/ui/tasks/T9','/ui/docs','/ui/docs?path=no','/ui/search?q=entry','/ui/search?scope=all&q=x','/ui/none'])
    await go('GET',path)
  await go('POST','/ui/tasks/T1/dispatch',{id:'d1',seat:'nobody',role:'dev'});await go('POST','/ui/tasks',{id:'?'})
  assert.ok(seen.length>=24);for(const s of seen) assert.doesNotMatch(s,/[\u3000-\u9fff\uff00-\uffef]/)
})
test('the /v1 delivery route forgets a send that never left, and keeps an uncertain one',async t=>{
  let error=Object.assign(Error('offline'),{notSent:true})
  const f=await fixture(t,{adapters:{deliver(x) {if(error) throw error;return x.bytes.length}}})
  await f.seed();await f.dev()
  await assert.rejects(f.deliver('d','dev'),/503/);error=null
  assert.equal((await f.deliver('d','dev')).status,'accepted')
  await f.dev('d2','j2','dev',2);error=Error('lost')
  await assert.rejects(f.deliver('d2','dev'),/502/);error=null;await assert.rejects(f.deliver('d2','dev'),/409/)
})

test('locale is one stored setting, announced to open pages',async t=>{
  const x=await boot(t);assert.equal((await x.ui.get('/ui/state')).locale,'en')
  const frames=[], req=http.get(x.app.origin+'/ui/events',{headers:{Cookie:x.ui.cookie}},res=>res.on('data',d=>frames.push(String(d))))
  t.after(()=>req.destroy());req.on('error',()=>{});await until(()=>frames.length===1)
  assert.deepEqual(await x.ui.post('/ui/settings',{id:'l1',locale:'zh-Hant'}),{protocol:1,locale:'zh-Hant'})
  await until(()=>frames.length>1);assert.equal((await x.ui.get('/ui/state')).locale,'zh-Hant')
  assert.equal((await x.ui.raw('POST','/ui/settings',{body:{id:'l2',locale:'fr'}})).status,400)
  await x.restart();assert.equal((await x.ui.get('/ui/state')).locale,'zh-Hant')
})
test('a seat gets the same packet, line and environment whatever the interface language',async t=>{
  const p=project(t), rounds=[]
  for(const locale of ['en','zh-Hant']) {
    // Same directories, ids and clock-free inputs: only the language and the minted credential may differ.
    for(const d of [p.trees,p.data+'/host',p.data+'/projects']) rmSync(d,{recursive:true,force:true})
    mkdirSync(p.trees,{mode:0o700})
    for(const b of p.git('for-each-ref','--format=%(refname:short)','refs/heads/murcott').split('\n').filter(Boolean)) {
      p.git('worktree','prune');p.git('branch','-D',b)
    }
    const x=await boot(t,{project:p});await x.ui.post('/ui/settings',{id:'l',locale});await task(x.ui)
    const term=await opened(x);await x.ui.post('/ui/dispatch/d1/send',{id:'s'})
    const packet=readFileSync(JSON.parse(/Task packet: ("[^"]+")/.exec(term.typed[0])[1]))
    const {MURCOTT_TOKEN,...env}=term.env;assert.match(MURCOTT_TOKEN,/^[\w-]{43}$/)
    rounds.push({packet:packet.toString('hex'),line:term.typed[0],env,argv:term.argv,cwd:term.cwd})
    assert.ok(!JSON.stringify([term.env,term.argv]).includes(locale==='en' ? '"en"' : locale) && !packet.includes(locale==='en' ? 'locale' : locale))
    await x.app.close()
  }
  assert.deepEqual(rounds[1],rounds[0])
})
test('a seat blocked before any candidate reaches the owner with its reason',async t=>{
  const x=await boot(t);await task(x.ui);const term=await opened(x);await x.ui.post('/ui/dispatch/d1/send',{id:'s'})
  const r=await seat(term,['receipt','--blocked'],'no write access\n');assert.equal(r.code,0,r.err)
  const cards=(await x.ui.get('/ui/tasks/T1')).cards
  assert.equal(cards.find(c=>c.id==='d1').stage,'received')
  assert.deepEqual((({type,work,text,by})=>({type,work,text,by}))(cards.at(-1)),{type:'receipt',work:'BLOCKED',text:'no write access\n',by:'claude'})
  assert.deepEqual((await x.ui.get('/ui/state')).tasks[0].stage,'deciding')
})
test('both host entry points run through a symbolic link',t=>{
  const p=project(t), link=join(p.root,'link');symlinkSync(fileURLToPath(new URL('..',import.meta.url)),link)
  for(const name of ['app','host']) assert.throws(()=>execFileSync(process.execPath,[join(link,'core',name+'.mjs')],{stdio:'pipe'}),
    e=>e.status===1 && /usage: node core\//.test(e.stderr))
})
