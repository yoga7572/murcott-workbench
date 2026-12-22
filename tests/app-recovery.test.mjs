import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { chmodSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { hash } from '../core/host-store.mjs'
import { createDispatch } from '../core/dispatch/dispatch.mjs'
import { prepareReview,prepareWriter } from '../core/dispatch/workspace.mjs'
import { open as herdr } from '../core/terminal/herdr.mjs'
import { boot,cardOf,gitIn,seat,until,ASK,DONE } from './app-fixture.mjs'
import { core as fakeCore,route,savedRepo,seatEnv,temp } from './n7-fixture.mjs'

const make=ui=>ui.post('/ui/tasks',{id:'T1',title:'t',text:ASK,acceptance:DONE})
const dispatch=(x,id,more={})=>x.ui.post('/ui/tasks/T1/dispatch',{id,seat:'claude',role:'dev',...more})
async function ready(x,id='d1') {
  await dispatch(x,id);await x.ui.post('/ui/dispatch/'+id+'/open',{id:id+'-o'})
  const term=x.backend.terminals.at(-1);term.status='idle'
  await until(async()=>(await cardOf(x,id)).actions.includes('send'))
  return term
}
async function deliver(x,term) {
  const git=gitIn(term.cwd,x.p.home);writeFileSync(join(term.cwd,'entry.mjs'),'changed\n');git('add','-A');git('commit','-qm','w')
  assert.equal((await seat(term,['candidate','n'])).code,0);assert.equal((await seat(term,['receipt','--done'],'ok\n')).code,0)
  return git('rev-parse','HEAD')
}
// A reviewer may ask again for the same changes; a development round at work cannot be pushed aside.
async function reviewing(x) {
  await make(x.ui);const dev=await ready(x);await x.ui.post('/ui/dispatch/d1/send',{id:'s'})
  const target=await deliver(x,dev), again=id=>dispatch(x,id??'r2',{seat:'codex',role:'review',target})
  await again('r1');await x.ui.post('/ui/dispatch/r1/open',{id:'r1-o'})
  const term=x.backend.terminals.at(-1);term.status='idle'
  await until(async()=>(await cardOf(x,'r1')).actions.includes('send'))
  return {term,again}
}
const gate=()=>{let release;const hold=new Promise(r=>{release=r});return {hold,release}}

test('a dispatch replaced while the backend is answering gets no packet',async t=>{
  const x=await boot(t), {term,again}=await reviewing(x), g=gate()
  x.backend.mode.hold=g.hold
  const sending=x.ui.post('/ui/dispatch/r1/send',{id:'s1'}).then(()=>null,e=>e)
  await new Promise(r=>setTimeout(r,100));await again()
  x.backend.mode.hold=null;g.release()
  assert.equal((await sending)?.code,'replaced');assert.equal(term.typed.length,0)
  assert.equal((await cardOf(x,'r1')).stage,'replaced')
})
test('a queued message is not typed into a dispatch that was replaced meanwhile',async t=>{
  const x=await boot(t), {term,again}=await reviewing(x), g=gate()
  x.backend.mode.hold=g.hold
  await x.ui.post('/ui/tasks/T1/say',{id:'m1',text:'wait',to:'codex',mode:'main'})
  await again();x.backend.mode.hold=null;g.release()
  await until(async()=>(await cardOf(x,'m1')).delivery==='none');assert.equal(term.typed.length,0)
})
test('after a restart a sent dispatch is watched again; nothing is opened or typed',async t=>{
  const x=await boot(t);await make(x.ui);const term=await ready(x)
  await x.ui.post('/ui/dispatch/d1/send',{id:'s'});await x.restart()
  assert.equal((await cardOf(x,'d1')).stage,'sent')
  term.turn++;term.status='done';await until(async()=>(await cardOf(x,'d1')).stage==='ended')
  assert.deepEqual([x.backend.terminals.length,term.typed.length],[1,1])
})
test('each step of the journal is synced into its directory before the next one relies on it',async t=>{
  const root=temp(t), spool=join(root,'spool'), log=[], mode={};mkdirSync(spool,{mode:0o700})
  const core=fakeCore(mode), inner=core.call
  core.call=(m,p)=>{if(m==='terminal.send' || m==='terminal.run') log.push(m);return inner(m,p)}
  const d=createDispatch({terminal:herdr({core}),spool,bindWriter(){},
    syncDir:p=>log.push(p===spool ? 'spool' : readdirSync(p).filter(n=>!n.endsWith('.tmp')).sort().join())})
  d.register('d',route(root))
  await d.open('d',{argv:['/synthetic'],path:'/bin',name:'dev',issue:()=>seatEnv})
  mode.refuse=true;await assert.rejects(d.send('d',Buffer.from('x')),{code:'not_sent'})
  assert.ok(!log.at(-1).includes('sending'),'the removal is synced too')
  mode.refuse=false;await d.send('d',Buffer.from('x'))
  assert.equal(log[0],'spool');assert.equal(log[log.indexOf('terminal.run')-1],'route.json,terminal.json')
  assert.equal(log[log.lastIndexOf('terminal.send')-1],'packet.md,route.json,sending,terminal.json')
  assert.equal(log.at(-1),'packet.md,route.json,sending,sent.json,terminal.json')
})
test('the real directory sync works on this system',t=>{
  const root=temp(t), spool=join(root,'spool');mkdirSync(spool,{mode:0o700})
  createDispatch({terminal:{},spool,bindWriter(){}}).register('d',route(root))
  assert.equal(readdirSync(spool).length,1)
})
test('a judgment from a page that has not seen the latest one is refused',async t=>{
  const x=await boot(t);await make(x.ui);const term=await ready(x);await x.ui.post('/ui/dispatch/d1/send',{id:'s'})
  const cand=await deliver(x,term), k=async()=>(await x.ui.get('/ui/tasks/T1')).cards.find(c=>c.type==='candidate')
  const judge=(id,verdict,more)=>x.ui.post('/ui/tasks/T1/judge',{id,cand,verdict,text:'because',seen:[],...more})
  assert.equal((await k()).judged,null)
  await assert.rejects(judge('j0','FAIL',{}),{status:400,code:'bad_request'})
  await judge('j1','FAIL',{judged:null});assert.equal((await k()).judged,'j1')
  await assert.rejects(judge('j2','PASS',{judged:null}),{status:409,code:'stale'})
  assert.equal((await k()).verdict,'FAIL')
  await judge('j3','PASS',{judged:'j1'});assert.deepEqual([(await k()).verdict,(await k()).judged],['PASS','j3'])
})
test('an interrupted checkout is continued although it holds the last place',async t=>{
  const x=await boot(t,{max:1});await make(x.ui);await dispatch(x,'d1')
  const leaf='T1-'+hash('d1').slice(0,8)
  prepareWriter({repo:x.p.repo,parent:x.p.trees,leaf,branch:'murcott/'+leaf,base:x.p.base,meta:x.p.meta}) // then the host died
  await x.ui.post('/ui/dispatch/d1/open',{id:'o'})
  assert.equal(x.backend.terminals.length,1);assert.deepEqual(readdirSync(x.p.trees),[leaf])
  await x.ui.post('/ui/tasks',{id:'T2',title:'t',text:ASK,acceptance:DONE})
  await assert.rejects(x.ui.post('/ui/tasks/T2/dispatch',{id:'d2',seat:'claude',role:'dev'}),{code:'worktree_limit'})
})
for(const where of ['its final name','a draft']) test('an unfinished review export under '+where+' is replaced by a whole one',async t=>{
  const x=await boot(t,{max:2});await make(x.ui);const term=await ready(x);await x.ui.post('/ui/dispatch/d1/send',{id:'s'})
  const cand=await deliver(x,term), leaf='T1-'+hash('r1').slice(0,8)
  await dispatch(x,'r1',{seat:'codex',role:'review',target:cand})
  const left=join(x.p.trees,where==='a draft' ? '.'+leaf+'.partial' : leaf)
  mkdirSync(left,{mode:0o700});writeFileSync(join(left,'entry.mjs'),'chan',{mode:0o400})
  await x.ui.post('/ui/dispatch/r1/open',{id:'o'})
  const cwd=x.backend.terminals.at(-1).cwd;assert.equal(cwd,join(x.p.trees,leaf))
  assert.equal(readFileSync(join(cwd,'entry.mjs'),'utf8'),'changed\n');assert.ok(existsSync(join(cwd,'old.txt')))
  assert.equal(readdirSync(x.p.trees).length,2)
})
test('a review export is taken up when whole, and never replaces files it did not write',t=>{
  const root=temp(t), {repo,parent,base}=savedRepo(root), plan={repo,parent,leaf:'r',base}
  const first=prepareReview(plan);assert.throws(()=>prepareReview(plan),/occupied/)
  assert.deepEqual(prepareReview({...plan,resume:true}),first)
  chmodSync(first.cwd,0o700);writeFileSync(join(first.cwd,'mine.txt'),'keep')
  assert.throws(()=>prepareReview({...plan,resume:true}),/something else/)
  assert.equal(readFileSync(join(first.cwd,'mine.txt'),'utf8'),'keep')
})
test('only an error decided before typing counts as not sent',async t=>{
  const dir=mkdtempSync(join(realpathSync('/tmp'),'mr-')), socket=join(dir,'c.sock');let kind, asked=0
  t.after(()=>rmSync(dir,{recursive:true,force:true}))
  const term={address:'t1',created_ms:1,labels:{murcott_dispatch:'l'},state:'live',reported:true,status:{state:'idle'},turn:0}
  const server=net.createServer(s=>{s.on('error',()=>{});let buf='';s.on('data',c=>{buf+=c;for(let n;(n=buf.indexOf('\n'))>=0;) {
    const q=JSON.parse(buf.slice(0,n));buf=buf.slice(n+1)
    if(q.method==='terminal.send') asked++
    s.write(JSON.stringify({jsonrpc:'2.0',id:q.id,...(q.method==='terminal.send' ? {error:{code:-32000,message:'m',data:{kind}}} :
      {result:q.method==='hello' ? {} : term})})+'\n')
  }})})
  await new Promise(r=>server.listen(socket,r));t.after(()=>server.close())
  const h={address:'t1',created:1,label:'l'}, b=herdr({socket})
  for(const [k,sure] of [['blocked',true],['status_mismatch',true],['finished',true],['not_found',true],['invalid_params',true],
    ['unavailable',false],['cancelled',false],['internal',false],['something_new',false]]) {
    kind=k;await assert.rejects(b.send(h,'x'),e=>(e.notSent===true)===sure,k)
  }
  // A program the Core may still consider starting would be answered with that doubtful "unavailable".
  const before=asked;term.created_ms=h.created=Date.now()
  assert.equal((await b.inspect(h)).idle,false);await assert.rejects(b.send(h,'x'),{notSent:true});assert.equal(asked,before)
})
