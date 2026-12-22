import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync,existsSync,lstatSync,mkdirSync,readFileSync,readdirSync,realpathSync,rmdirSync,rmSync,statSync,symlinkSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { cliProblem,envProblem as askEnv,parentProblem,programOf } from '../core/preflight.mjs'
import { refusal,REFUSALS } from '../core/refusals.mjs'
import { socketFor } from '../core/host.mjs'
import { claimWriter,prepareWriter } from '../core/dispatch/workspace.mjs'
import { timeline } from '../web/timeline.mjs'
import { handTimer } from './patience.mjs'
import { boot,cardOf,gitIn,looked,project,seat,until,ASK,DONE } from './app-fixture.mjs'

const make=(x,id='T1')=>x.ui.post('/ui/tasks',{id,title:'t',text:ASK,acceptance:DONE})
const cards=async(x,task='T1')=>(await x.ui.get('/ui/tasks/'+task)).cards
const state=x=>x.ui.get('/ui/state')
async function opened(x,id,body={},task='T1') {
  await x.ui.post('/ui/tasks/'+task+'/dispatch',{id,seat:'claude',role:'dev',...body})
  await x.ui.post('/ui/dispatch/'+id+'/open',{id:id+'-o'})
  const term=x.backend.terminals.at(-1);term.status='idle';await until(async()=>(await cardOf(x,id,task)).actions.includes('send'))
  await x.ui.post('/ui/dispatch/'+id+'/send',{id:id+'-s'});return term
}
async function deliver(x,id,text,task='T1') {
  const term=await opened(x,id,{},task), git=gitIn(term.cwd,x.p.home)
  writeFileSync(join(term.cwd,'entry.mjs'),text);git('add','-A');git('commit','-qm','work '+id)
  assert.equal((await seat(term,['candidate','n'])).code,0);assert.equal((await seat(term,['receipt','--done'],'ok\n')).code,0)
  term.status='idle';return {term,git,cand:git('rev-parse','HEAD')}
}
const judge=(x,id,cand,verdict)=>x.ui.post('/ui/tasks/T1/judge',{id,cand,verdict,text:'because',seen:[],judged:null})
const checkOf=async(x,cand)=>(await cards(x)).findLast(c=>c.type==='check' && c.cand===cand)

test('a folder others can open is named with its repair, and nothing is started or written',async t=>{
  const p=project(t);chmodSync(p.trees,0o755)
  const x=await boot(t,{project:p}), fix="chmod 700 '"+p.trees+"'"
  assert.deepEqual((await state(x)).setup,[{code:'parent_not_private',path:p.trees,fix}])
  await assert.rejects(x.ui.post('/ui/start',{id:'T1',text:ASK,seat:'claude'}),{status:409,code:'parent_not_private',detail:{path:p.trees,fix}})
  assert.deepEqual((await state(x)).tasks,[]);await make(x)
  for(const start of [true,false]) await assert.rejects(x.ui.post('/ui/tasks/T1/dispatch',{id:'d1',seat:'claude',role:'dev',start}),{code:'parent_not_private'})
  assert.equal((await cards(x)).some(c=>c.type==='dispatch'),false)
  assert.equal(statSync(p.trees).mode & 0o777,0o755,'the host does not change a folder it did not make')
  chmodSync(p.trees,0o700);assert.deepEqual((await state(x)).setup,[]);await opened(x,'d1')
})
test('everything that is missing is listed at once',async t=>{
  const p=project(t), file=join(p.data,'app.json'), c=JSON.parse(readFileSync(file,'utf8'))
  c.seats[2].command=['/nonexistent/codex'];c.project.base='gone';writeFileSync(file,JSON.stringify(c))
  chmodSync(p.trees,0o750);const x=await boot(t,{project:p});x.backend.mode.down=true
  await until(async()=>(await state(x)).setup.length===4)
  assert.deepEqual((await state(x)).setup.map(s=>s.code),['parent_not_private','base_missing','seat_cli_missing','terminal_unreachable'])
  chmodSync(p.trees,0o700);await make(x);const go=seat=>x.ui.post('/ui/tasks/T1/dispatch',{id:'d1',seat,role:'dev',start:true})
  await assert.rejects(go('codex'),{code:'seat_cli_missing',detail:{seat:'CODEX',path:'/nonexistent/codex'}})
  await assert.rejects(go('claude'),{code:'base_missing'});p.git('branch','gone')
  await assert.rejects(go('claude'),{status:503,code:'terminal_unreachable'})
  assert.equal((await cards(x)).some(c=>c.type==='dispatch'),false);x.backend.mode.down=false;await go('claude')
})
test('each kind of unusable folder has its own code',t=>{
  const p=project(t);assert.equal(parentProblem(p.trees),null)
  assert.equal(parentProblem(join(p.root,"it's")).detail.fix,"mkdir -p -m 700 '"+p.root+"/it'\\''s'")
  writeFileSync(join(p.root,'file'),'');assert.equal(parentProblem(join(p.root,'file')).code,'parent_not_directory')
  if(process.getuid()) assert.equal(parentProblem('/usr').code,'parent_not_owned')
  assert.throws(()=>refusal(409,'no_such_code','x'),/without words/)
})

// Stands for `codex sandbox`: hides the names its command line does not let through.
function fakeCodex(t) {
  const p=project(t), file=join(p.root,'codex')
  writeFileSync(file,`#!/bin/sh
[ "$1" = sandbox ] || exit 9
shift; all=0; only=
while [ "$1" != -- ]; do
  case "$2" in *inherit=*all*) all=1;; *include_only=*) only="$2";; *mute*) exit 3;; esac; shift 2
done; shift
for n in PROJECT SOCKET TASK TOKEN; do
  case "$only" in *MURCOTT_$n*) k=$all;; *) k=0;; esac; [ $k = 1 ] || unset MURCOTT_$n
done
exec "$@"
`,{mode:0o700});return {p,file}
}
const example=()=>JSON.parse(readFileSync(new URL('../docs/app.example.json',import.meta.url),'utf8')).seats.find(s=>s.id==='codex').command
test('a Codex seat that could not report is refused; the documented one passes',async t=>{
  const {after}=handTimer(), envProblem=seat=>askEnv(seat,{after}) // how long it takes is not the question here
  const {p,file}=fakeCodex(t), of=(...command)=>({id:'codex',name:'Codex',path:'/usr/bin:/bin',command})
  const good=[file,...example().slice(1)]
  assert.equal(await envProblem(of(...good)),null)
  assert.equal(await envProblem(of('/usr/bin/env','-u','X','CODEX_HOME=/tmp/none',...good)),null,'also behind env')
  const bad=await envProblem(of(file));assert.equal(bad.code,'seat_env_blocked')
  assert.equal(bad.detail.missing,'MURCOTT_PROJECT, MURCOTT_SOCKET, MURCOTT_TASK, MURCOTT_TOKEN')
  assert.equal((await envProblem(of(file,'-c','mute=1'))).code,'seat_env_unknown')
  assert.equal(await envProblem(of(process.execPath)),null,'only Codex is asked')
  const conf=join(p.data,'app.json'), c=JSON.parse(readFileSync(conf,'utf8'));c.seats[2].command=[file];writeFileSync(conf,JSON.stringify(c))
  const x=await boot(t,{project:p,after});await until(async()=>(await state(x)).setup.length===1);await make(x)
  await assert.rejects(x.ui.post('/ui/tasks/T1/dispatch',{id:'d1',seat:'codex',role:'dev',start:true}),{code:'seat_env_blocked'})
  assert.equal((await cards(x)).some(c=>c.type==='dispatch'),false)
})
test('a CLI that does not say whether it could report is given up after 15 seconds',async t=>{
  const p=project(t), file=join(p.root,'codex'), up=join(p.root,'up'), time=handTimer()
  writeFileSync(file,"#!/bin/sh\necho $$ > '"+up+"'\nexec sleep 1000\n",{mode:0o700})
  const asked=askEnv({id:'codex',name:'Codex',path:'/usr/bin:/bin',command:[file]},{after:time.after})
  const pid=()=>existsSync(up) && Number(readFileSync(up,'utf8')) // the file is there before the number is
  await until(pid);assert.deepEqual(time.lengths(),[15000]);time.ring(15000)
  assert.deepEqual(await asked,{code:'seat_env_unknown',detail:{seat:'Codex'}})
  assert.deepEqual(time.lengths(),[])
  await until(()=>{try {process.kill(pid(),0);return false} catch {return true}},'the program is ended')
})
test('the program behind env is the one looked for',()=>{
  const of=(...command)=>({name:'S',path:'/usr/bin:/bin',command})
  assert.equal(programOf(of('/usr/bin/env','-u','A','B=1','sh','-c')).file,'/usr/bin/sh'.replace('/usr',existsSync('/usr/bin/sh') ? '/usr' : ''))
  assert.equal(cliProblem(of('/usr/bin/env','-u','A','nope-cli')).detail.path,'nope-cli')
  assert.equal(cliProblem(of('/usr/bin/env','-S','whatever')),null,'not understood, so nothing is claimed')
})

test('the socket has a short private place however long the data directory is',async t=>{
  const p=project(t), long=join(p.root,...Array(4).fill('a-rather-long-directory-name-in-a-deep-tree'));mkdirSync(long,{recursive:true,mode:0o700})
  writeFileSync(join(long,'app.json'),readFileSync(join(p.data,'app.json')))
  const x=await boot(t,{project:{...p,data:long}}), path=x.app.socket
  assert.ok(Buffer.byteLength(join(long,'host','murcott.sock'))>103 && Buffer.byteLength(path)<=103)
  assert.equal(lstatSync(path).mode & 0o777,0o600);assert.equal(lstatSync(join(path,'..')).mode & 0o777,0o700)
  await make(x);const term=await opened(x,'d1');assert.equal(term.env.MURCOTT_SOCKET,path);assert.equal((await seat(term,['say','hello'])).code,0)
  assert.equal(statSync(term.cwd).mode & 0o777,0o700,'the working copy too')
})
test('two data directories never share a socket; a home that is too long falls back; a wide folder is refused',t=>{
  const p=project(t);assert.notEqual(socketFor('/a',p.home),socketFor('/b',p.home));assert.equal(socketFor('/a',p.home),socketFor('/a',p.home))
  const far=socketFor('/a',join(p.home,'x'.repeat(120)));assert.ok(far.startsWith(join(realpathSync('/tmp'),'murcott-'+process.getuid()+'/')))
  try {rmdirSync(join(far,'..'))} catch {} // unless a host of this user is in it
  chmodSync(join(p.home,'.murcott','run'),0o755);assert.throws(()=>socketFor('/a',p.home),/chmod 700/)
})

test('the same line goes on in the same working copy and takes no second place',async t=>{
  const x=await boot(t,{max:1});await make(x);const one=await deliver(x,'d1','one\n');await judge(x,'j1',one.cand,'FAIL')
  one.term.status='working';await until(async()=>(await cardOf(x,'d1')).actions.length===0)
  const again=start=>x.ui.post('/ui/tasks/T1/dispatch',{id:'d2',seat:'claude2',role:'dev',start})
  await assert.rejects(again(true),{status:409,code:'tree_in_use'});assert.equal((await cards(x)).some(c=>c.id==='d2'),false)
  one.term.status='idle';await again(true)
  const two=x.backend.terminals.at(-1);assert.equal(x.backend.terminals.length,2);assert.equal(two.cwd,one.term.cwd)
  assert.deepEqual(readdirSync(x.p.trees).length,1);assert.equal(one.git('branch','--list','murcott/*').split('\n').length,1)
  assert.deepEqual((await state(x)).worktrees.held.map(h=>h.ref),['d2'])
  await assert.rejects(x.ui.post('/ui/dispatch/d1/release',{id:'r'}),{code:'replaced'})
})
test('only the dispatch before may hand its working copy on',t=>{
  const p=project(t), tree=prepareWriter({repo:p.repo,parent:p.trees,leaf:'a',branch:'murcott/a',base:p.base,meta:p.meta})
  claimWriter(tree,'d1');claimWriter(tree,'d1');assert.throws(()=>claimWriter(tree,'d2'));assert.throws(()=>claimWriter(tree,'d3','d2'))
  claimWriter(tree,'d2','d1');claimWriter(tree,'d2','d1');assert.throws(()=>claimWriter(tree,'d1'))
})
test('a review copy takes no place and goes when the review is in and its program is quiet',async t=>{
  const x=await boot(t,{max:1});await make(x);const {cand,term:dev}=await deliver(x,'d1','one\n')
  const term=await opened(x,'r1',{seat:'codex',role:'review',target:cand});assert.equal((await state(x)).worktrees.used,1)
  term.status='working';const r=await seat(term,['receipt','--done'],'fine\n');assert.equal(r.code,0,r.err)
  await looked(x);assert.ok(existsSync(term.cwd),'its last words come first')
  term.status='idle';await until(()=>!existsSync(term.cwd));assert.ok(existsSync(dev.cwd))
  assert.equal(x.p.git('rev-parse',cand),cand);assert.equal((await cardOf(x,'r1')).stage,'received')
})
test('a replaced review leaves no copy behind',async t=>{
  const x=await boot(t);await make(x);const {cand}=await deliver(x,'d1','one\n')
  const term=await opened(x,'r1',{seat:'codex',role:'review',target:cand});term.status='idle'
  await x.ui.post('/ui/tasks/T1/dispatch',{id:'r2',seat:'codex',role:'review',target:cand});await until(()=>!existsSync(term.cwd))
})
test('release: only clean and decided work, the branch stays, and the work can still be checked',async t=>{
  const x=await boot(t,{max:1,commands:['cat entry.mjs']});await make(x);const {cand,term,git}=await deliver(x,'d1','one\n')
  const release=()=>x.ui.post('/ui/dispatch/d1/release',{id:'r'}), offered=async()=>(await cardOf(x,'d1')).actions.includes('release')
  assert.equal(await offered(),false);await assert.rejects(release(),{status:409,code:'no_verdict'})
  await judge(x,'j1',cand,'PASS');await until(offered);assert.equal((await state(x)).worktrees.held[0].release,true)
  writeFileSync(join(term.cwd,'loose.txt'),'x');await assert.rejects(release(),{code:'tree_dirty'});assert.equal(await offered(),false)
  rmSync(join(term.cwd,'loose.txt'));term.status='working';await assert.rejects(release(),{code:'tree_in_use'})
  x.backend.mode.down=true;await assert.rejects(release(),{status:503,code:'terminal_unreachable'});x.backend.mode.down=false
  term.status='idle';const branch=git('symbolic-ref','--short','HEAD');await release()
  assert.equal(existsSync(term.cwd),false);assert.equal(x.p.git('rev-parse',branch),cand);assert.equal(x.p.git('worktree','list').split('\n').length,1)
  assert.deepEqual([(await state(x)).worktrees.used,(await state(x)).worktrees.held],[0,[]]);await assert.rejects(x.ui.post('/ui/dispatch/d1/release',{id:'r2'}),{code:'already_released'})
  await x.ui.post('/ui/tasks/T1/check',{id:'c1',cand});await until(async()=>(await checkOf(x,cand))?.state==='passed')
  const next=await opened(x,'d2');assert.notEqual(next.cwd,term.cwd);assert.equal(readFileSync(join(next.cwd,'entry.mjs'),'utf8'),'one\n','goes on from the work')
})

const releaseOf=(x,ref='d1',body={})=>x.ui.post('/ui/dispatch/'+ref+'/release',{id:'r'+Math.random().toString(36).slice(2),...body})
const offers=async(x,ref='d1')=>(await cardOf(x,ref)).actions.includes('release')
for(const [mark,undo] of [['--assume-unchanged','--no-assume-unchanged'],['--skip-worktree','--no-skip-worktree']])
test('release: a file marked '+mark+' keeps the copy, changed or not, until the mark is gone',async t=>{
  const x=await boot(t);await make(x);const {term,git,cand}=await deliver(x,'d1','one\n');await judge(x,'j1',cand,'PASS')
  git('update-index',mark,'old.txt');writeFileSync(join(term.cwd,'old.txt'),'only here\n')
  assert.equal(git('status','--porcelain').replace('?? .meta',''),'','Git itself says nothing')
  await assert.rejects(releaseOf(x),{status:409,code:'tree_marked',detail:{path:term.cwd,n:1,file:'old.txt'}})
  await assert.rejects(releaseOf(x,'d1',{ignored:9}),{code:'tree_marked'},'not something to agree to')
  assert.equal(readFileSync(join(term.cwd,'old.txt'),'utf8'),'only here\n')
  assert.equal(await offers(x),false);assert.equal((await state(x)).worktrees.held[0].release,false)
  git('update-index',undo,'old.txt');await assert.rejects(releaseOf(x),{code:'tree_dirty'})
  git('checkout','--','old.txt');git('update-index',mark,'old.txt');await assert.rejects(releaseOf(x),{code:'tree_marked'})
  git('update-index',undo,'old.txt');await releaseOf(x);assert.equal(existsSync(term.cwd),false)
})
test('release: files Git ignores are counted, and go only when that many were agreed to',async t=>{
  const x=await boot(t);await make(x);const {term,git,cand}=await deliver(x,'d1','one\n');await judge(x,'j1',cand,'PASS')
  const at=(...p)=>join(term.cwd,...p)
  writeFileSync(git('rev-parse','--path-format=absolute','--git-path','info/exclude'),'/.meta\n.env\nlib/\n')
  writeFileSync(at('.env'),'a');mkdirSync(at('lib','deep'),{recursive:true});writeFileSync(at('lib','a'),'');writeFileSync(at('lib','deep','檔 b'),'')
  await until(()=>offers(x),'the owner may ask')
  await assert.rejects(releaseOf(x),{status:409,code:'ignored_files',detail:{path:term.cwd,n:3}});assert.ok(existsSync(at('.env')))
  writeFileSync(at('lib','late'),'');await assert.rejects(releaseOf(x,'d1',{ignored:3}),{code:'ignored_files',detail:{path:term.cwd,n:4}},'one more since then')
  for(const ignored of [-1,'4',1.5]) await assert.rejects(releaseOf(x,'d1',{ignored}),{code:'bad_request'})
  writeFileSync(at('loose.txt'),'');await assert.rejects(releaseOf(x,'d1',{ignored:4}),{code:'tree_dirty'});rmSync(at('loose.txt'))
  // A repository inside an ignored folder is counted by its files and not as one.
  gitIn(at('lib','deep'),x.p.home)('init','-q');const n=await releaseOf(x,'d1',{ignored:4}).catch(e=>e.detail.n);assert.ok(n>5,String(n))
  await releaseOf(x,'d1',{ignored:n});assert.equal(existsSync(term.cwd),false);assert.equal(x.p.git('cat-file','-t',cand),'commit')
})
test('release: work reported as blocked before any candidate gives its copy back too',async t=>{
  const x=await boot(t,{max:1});await make(x);const term=await opened(x,'d1')
  await assert.rejects(releaseOf(x),{code:'no_verdict'});assert.equal((await seat(term,['receipt','--blocked'],'cannot\n')).code,0)
  term.status='working';await assert.rejects(releaseOf(x),{code:'tree_in_use'});term.status='idle';await until(()=>offers(x))
  writeFileSync(join(term.cwd,'loose.txt'),'');await assert.rejects(releaseOf(x),{code:'tree_dirty'});rmSync(join(term.cwd,'loose.txt'))
  await releaseOf(x);assert.equal(existsSync(term.cwd),false);assert.equal((await state(x)).worktrees.used,0);await opened(x,'d2')
})
test('release: blocked work that has a candidate still waits for its verdict',async t=>{
  const x=await boot(t);await make(x);const term=await opened(x,'d1'), git=gitIn(term.cwd,x.p.home)
  writeFileSync(join(term.cwd,'entry.mjs'),'half\n');git('add','-A');git('commit','-qm','half')
  assert.equal((await seat(term,['candidate','half'])).code,0);assert.equal((await seat(term,['receipt','--blocked'],'stuck\n')).code,0);term.status='idle'
  await looked(x);assert.equal(await offers(x),false);await assert.rejects(releaseOf(x),{code:'no_verdict'})
  await judge(x,'j1',git('rev-parse','HEAD'),'FAIL');await releaseOf(x)
})
test('a review copy stays one by the record of the host, whatever the reviewer puts in it',async t=>{
  const x=await boot(t,{max:2});await make(x);const {cand,term:dev}=await deliver(x,'d1','one\n')
  const term=await opened(x,'r1',{seat:'codex',role:'review',target:cand}), used=async()=>(await state(x)).worktrees.used
  chmodSync(term.cwd,0o700);gitIn(term.cwd,x.p.home)('init','-q');assert.ok(existsSync(join(term.cwd,'.git')))
  assert.equal(await used(),1);await make(x,'T2');const other=await opened(x,'e1',{},'T2');assert.equal(await used(),2,'there was room')
  await x.restart();assert.equal(await used(),2,'the record outlives the host')
  term.status='working';assert.equal((await seat(term,['receipt','--done'],'fine\n')).code,0);term.status='idle'
  await until(()=>!existsSync(term.cwd));assert.ok(existsSync(dev.cwd) && existsSync(other.cwd))
  // And the other way round: a developer's copy without .git keeps its place.
  rmSync(join(other.cwd,'.git'));assert.equal(await used(),2)
})
test('a review folder that was swapped for a link is not followed',async t=>{
  const x=await boot(t);await make(x);const {cand,term:dev}=await deliver(x,'d1','one\n'), term=await opened(x,'r1',{seat:'codex',role:'review',target:cand})
  chmodSync(term.cwd,0o700);chmodSync(x.p.trees,0o700);rmSync(term.cwd,{recursive:true});symlinkSync(dev.cwd,term.cwd)
  assert.equal((await seat({...term,cwd:x.p.root},['receipt','--done'],'fine\n')).code,0);term.status='idle';await looked(x)
  assert.equal(readFileSync(join(dev.cwd,'entry.mjs'),'utf8'),'one\n')
})

test('every seat that waits stands in "needs you", two at once and in one task too',async t=>{
  const x=await boot(t);await make(x);await make(x,'T2')
  const {cand,term:a}=await deliver(x,'d1','one\n'), b=await opened(x,'r1',{seat:'codex',role:'review',target:cand}), c=await opened(x,'e1',{seat:'claude2'},'T2')
  const invariant=async()=>{
    const s=await state(x), rows=s.queues.decide.concat(s.queues.anomalies)
    for(const task of s.tasks) for(const d of (await cards(x,task.id)).filter(c=>c.type==='dispatch')) {
      const i=['d1','r1','e1'].indexOf(d.id), blocked=[a,b,c][i].status==='blocked'
      assert.equal(d.waiting==='answer',blocked,d.id);assert.equal(rows.some(r=>r.ref===d.id),d.waiting!==null,d.id);if(d.waiting) assert.ok(task.needsMe)
    }
    return rows.map(r=>r.kind+' '+r.ref).filter(r=>!r.startsWith('candidate'))
  }
  for(const waits of [[b],[b,c],[a,b,c],[c],[]]) {
    for(const term of [a,b,c]) term.status=waits.includes(term) ? 'blocked' : 'working'
    await until(async()=>(await state(x)).queues.decide.filter(q=>q.kind==='answer').length===waits.length)
    assert.equal((await invariant()).length,waits.length)
  }
  // One that stopped without a report waits for the owner as well.
  c.turn++;c.status='idle';await until(async()=>(await cardOf(x,'e1','T2')).stage==='ended');assert.deepEqual(await invariant(),['stopped e1'])
})

test('a candidate that is not where the work stands is not run and never shown as passed',async t=>{
  const x=await boot(t,{commands:['true']});await make(x);const {cand,git}=await deliver(x,'d1','one\n')
  git('commit','-q','--allow-empty','-m','later');await x.ui.post('/ui/tasks/T1/check',{id:'c1',cand})
  await until(async()=>(await checkOf(x,cand))?.state==='skipped');const k=await checkOf(x,cand)
  assert.deepEqual([k.reason,k.results],['not_head',[]]);assert.equal((await cards(x)).find(c=>c.type==='candidate').checks.state,'skipped')
  git('reset','-q','--hard',cand);await x.ui.post('/ui/tasks/T1/check',{id:'c2',cand});await until(async()=>(await checkOf(x,cand)).state==='passed')
})
test('the dispatch names the commands that will run after it',async t=>{
  const x=await boot(t,{commands:['node --test','npm run lint']});await make(x);const {cand}=await deliver(x,'d1','one\n')
  assert.deepEqual((await cardOf(x,'d1')).checks,['node --test','npm run lint']);assert.deepEqual((await state(x)).project.checks,{commands:['node --test','npm run lint'],auto:false})
  await opened(x,'r1',{seat:'codex',role:'review',target:cand});assert.deepEqual((await cardOf(x,'r1')).checks,[])
})

test('a card and a reply of the same second keep their order',async t=>{
  const x=await boot(t);await make(x);const {cand}=await deliver(x,'d1','one\n')
  const card=(await cards(x)).find(c=>c.cand===cand), at=Date.parse(card.at), say=(id,ms)=>({id,kind:'text',by:'seat',at:new Date(at+ms).toISOString(),text:id})
  assert.match(card.at,/\.\d{3}[+-]/)
  const rows=timeline([card],[{dispatch:'d1',seat:'claude',items:[say('before',-1),say('after',1)]}]).filter(r=>r.type!=='head').map(r=>r.id)
  assert.deepEqual(rows,['before',card.id,'after'])
})

test('every refusal in the source is on the list the page has words for',()=>{
  const root=new URL('../core/',import.meta.url);let seen=0
  for(const f of readdirSync(root,{recursive:true}).filter(f=>f.endsWith('.mjs'))) {
    const text=readFileSync(new URL(f,root),'utf8')
    for(const [,code] of text.matchAll(/(?:refusal\(\d{3},|refuse\([^\n]*?,\d{3},|\bis\()'([a-z_0-9]+)'/g)) {
      if(!/refusal|refuse/.test(text)) continue
      if(f.endsWith('cards.mjs')) continue // stages, not refusals
      seen++;assert.ok(REFUSALS.has(code),f+': '+code)
    }
  }
  assert.ok(seen>=40,String(seen))
})
