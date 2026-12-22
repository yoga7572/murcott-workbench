// Nothing that was in a working copy is lost when it goes: it is in the recycle area.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync,existsSync,mkdirSync,readFileSync,readdirSync,renameSync,statSync,utimesSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { KEEP,openRecycle } from '../core/dispatch/recycle.mjs'
import { prepareReview,prepareWriter,removeReview,removeWriter } from '../core/dispatch/workspace.mjs'
import { boot,call,cardOf,deliver,gitIn,judge,looked,opened,project,releaseOf,seat,until,ASK,DONE } from './app-fixture.mjs'

const DAY=86400000
const make=x=>x.ui.post('/ui/tasks',{id:'T1',title:'t',text:ASK,acceptance:DONE})
const bin=async x=>(await x.ui.get('/ui/state')).recycle.items
const text=(...p)=>readFileSync(join(...p),'utf8')
const registered=p=>p.git('worktree','list').split('\n').length-1
async function accepted(t,options) {
  const x=await boot(t,options);await make(x);const d=await deliver(x,'d1','one\n');await judge(x,'j1',d.cand,'PASS');return {x,...d}
}
// The same without the app: one copy, one recycle area, a clock set by hand.
function alone(t,more={}) {
  const p=project(t), time={now:Date.UTC(2026,11,22)}, dir=join(p.data,'recycle'), recycle=openRecycle(dir,{clock:()=>time.now,...more})
  t.after(()=>recycle.close())
  const writer=(leaf='w')=>prepareWriter({repo:p.repo,parent:p.trees,leaf,branch:'murcott/'+leaf,base:p.base,meta:p.meta})
  return {p,time,dir,recycle,writer}
}
function submodule(p) {
  const lib=join(p.root,'lib');mkdirSync(lib);const g=gitIn(lib,p.home);g('init','-q');writeFileSync(join(lib,'a'),'a');g('add','.');g('commit','-qm','a')
  p.git('-c','protocol.file.allow=always','submodule','add','-q',lib,'vendor/lib');p.git('commit','-qm','sub')
}

test('release: a file in the folder of a submodule, which Git does not report, is in the recycle area',async t=>{
  const p=project(t);submodule(p);const {x,term,git}=await accepted(t,{project:p}), branch=git('symbolic-ref','--short','HEAD'), tip=git('rev-parse','HEAD')
  writeFileSync(join(term.cwd,'vendor/lib/notes.txt'),'only here\n');assert.equal(git('status','--porcelain','--untracked-files=all'),'')
  await releaseOf(x);assert.equal(existsSync(term.cwd),false);const [item,...none]=await bin(x);assert.deepEqual(none,[])
  assert.equal(text(item.path,'vendor/lib/notes.txt'),'only here\n');assert.equal(text(item.path,'entry.mjs'),'one\n')
  assert.deepEqual([item.task,item.ref,item.seat,item.role,item.gen,item.from],['T1','d1','claude','dev',1,term.cwd])
  assert.equal(Date.parse(item.until)-Date.parse(item.at),7*DAY);assert.ok(item.path.startsWith(join(p.data,'recycle')+'/'))
  assert.equal(statSync(join(p.data,'recycle')).mode & 0o777,0o700)
  assert.deepEqual([registered(p),p.git('rev-parse',branch)],[0,tip],'Git has let go of the folder and keeps the branch')
  await until(async()=>(await bin(x))[0].bytes>0,'its size is measured')
})
test('release: a change hidden from Git by core.trustctime and core.checkStat is in the recycle area',async t=>{
  const {x,term,git}=await accepted(t), f=join(term.cwd,'old.txt'), then=new Date('2020-01-01T00:00:00Z')
  git('config','core.trustctime','false');git('config','core.checkStat','minimal')
  utimesSync(f,then,then);git('update-index','--refresh');writeFileSync(f,'BYE\n');utimesSync(f,then,then)
  assert.equal(git('status','--porcelain').replace('?? .meta',''),'','Git itself says nothing')
  await releaseOf(x);assert.equal(existsSync(term.cwd),false);assert.equal(text((await bin(x))[0].path,'old.txt'),'BYE\n')
})
test('release: an ignored file written after the look is in the recycle area',t=>{
  // Written at the last moment there is: when the folder is about to move.
  const {p,recycle,writer}=alone(t,{rename(from,to) {if(from===tree.cwd) writeFileSync(join(from,'late'),'x');renameSync(from,to)}})
  writeFileSync(join(p.repo,'.git/info/exclude'),'late\n');const tree=writer();removeWriter(tree,0,recycle)
  assert.equal(existsSync(tree.cwd),false);assert.equal(text(recycle.list()[0].path,'late'),'x')
})
test('a review copy goes to the recycle area, and so does a folder that appears in its old place',async t=>{
  const x=await boot(t);await make(x);const {cand}=await deliver(x,'d1','one\n'), term=await opened(x,'r1',{seat:'codex',role:'review',target:cand})
  chmodSync(term.cwd,0o700);writeFileSync(join(term.cwd,'found.md'),'a finding\n');chmodSync(term.cwd,0o500)
  assert.equal((await seat(term,['receipt','--done'],'fine\n')).code,0);term.status='idle';await until(()=>!existsSync(term.cwd))
  const [first]=await bin(x);assert.equal(text(first.path,'found.md'),'a finding\n');assert.deepEqual([first.ref,first.role,first.seat],['r1','review','codex'])
  mkdirSync(term.cwd);gitIn(term.cwd,x.p.home)('init','-q');writeFileSync(join(term.cwd,'new.txt'),'mine\n')
  await until(async()=>(await bin(x)).length===2);assert.equal(existsSync(term.cwd),false)
  const second=(await bin(x)).find(i=>i.id!==first.id);assert.equal(text(second.path,'new.txt'),'mine\n');assert.ok(existsSync(join(second.path,'.git')))
  await x.ui.post('/ui/recycle/empty',{id:'e1',items:[first.id,second.id]});assert.deepEqual(readdirSync(join(x.p.data,'recycle')),[],'read-only folders too')
})
test('the commits inside a submodule move with the working copy',t=>{
  const {p,recycle,writer}=alone(t);submodule(p);p.base=p.git('rev-parse','HEAD');const tree=writer(), git=gitIn(tree.cwd,p.home)
  git('-c','protocol.file.allow=always','submodule','update','-q','--init')
  const sub=gitIn(join(tree.cwd,'vendor/lib'),p.home), was=sub('rev-parse','HEAD');sub('commit','-q','--allow-empty','-m','only here')
  const mine=sub('rev-parse','HEAD');sub('checkout','-q',was);assert.equal(git('status','--porcelain'),'')
  const id=removeWriter(tree,0,recycle);assert.equal(registered(p),0)
  assert.equal(gitIn(p.root,p.home)('--git-dir='+join(p.data,'recycle',id,'modules/vendor/lib'),'--work-tree=.','cat-file','-t',mine),'commit')
})
test('where a rename is not possible the copy stays whole, with the reason, and nothing is deleted',t=>{
  const other=()=>{throw Object.assign(Error('EXDEV: cross-device link not permitted'),{code:'EXDEV'})}
  const {p,dir,recycle,writer}=alone(t,{rename:other}), tree=writer(), leaf='r', review=prepareReview({repo:p.repo,parent:p.trees,leaf,base:p.base})
  assert.throws(()=>removeWriter(tree,0,recycle),{status:409,code:'recycle_elsewhere',detail:{path:tree.cwd,to:dir}})
  assert.throws(()=>removeReview(review,recycle),{code:'recycle_elsewhere'})
  assert.equal(text(tree.cwd,'old.txt'),'bye\n');assert.equal(text(review.cwd,'old.txt'),'bye\n');assert.equal(statSync(review.cwd).mode & 0o777,0o500)
  assert.equal(registered(p),1);assert.deepEqual(readdirSync(dir),[])
})
test('when Git keeps the registration the folder goes back to its place',t=>{
  const {p,dir,recycle,writer}=alone(t), tree=writer();p.git('worktree','lock',tree.cwd)
  assert.throws(()=>removeWriter(tree,0,recycle),/locked/);assert.equal(text(tree.cwd,'old.txt'),'bye\n');assert.deepEqual(readdirSync(dir),[])
  p.git('worktree','unlock',tree.cwd);removeWriter(tree,0,recycle);assert.equal(registered(p),0)
})
test('a move that was cut short before Git was told is finished later',t=>{
  const {p,dir,recycle,writer}=alone(t), tree=writer(), box=join(dir,'x');mkdirSync(box)
  writeFileSync(join(box,'item.json'),JSON.stringify({at:Date.UTC(2026,11,22),name:'w',from:tree.cwd,role:'dev',repo:p.repo}));renameSync(tree.cwd,join(box,'w'))
  assert.equal(registered(p),1);recycle.sweep();assert.equal(registered(p),0);assert.equal(text(box,'w','old.txt'),'bye\n')
})
test('an item is deleted when seven days are over and not before; what was taken back is only forgotten',async t=>{
  const {p,time,dir,recycle,writer}=alone(t), gone=()=>until(()=>readdirSync(dir).length===1)
  const a=removeWriter(writer('a'),0,recycle);time.now+=DAY;const b=removeWriter(writer('b'),0,recycle)
  removeReview(prepareReview({repo:p.repo,parent:p.trees,leaf:'c',base:p.base}),recycle);assert.equal(recycle.list().length,3)
  renameSync(recycle.list().find(i=>i.role==='review').path,join(p.root,'back'));mkdirSync(join(dir,'not-ours'))
  recycle.sweep();await until(()=>recycle.list().length===2);assert.equal(text(p.root,'back','old.txt'),'bye\n')
  time.now+=KEEP-DAY-1;recycle.sweep();await recycle.close();assert.deepEqual(recycle.list().map(i=>i.id),[b,a])
  time.now+=1;recycle.sweep();await until(()=>!existsSync(join(dir,a)));assert.deepEqual(recycle.list().map(i=>i.id),[b])
  time.now+=DAY;recycle.sweep();await gone();assert.deepEqual(readdirSync(dir),['not-ours'],'a folder without a record is left alone')
  assert.equal(p.git('branch','--list','murcott/*').split('\n').length,2,'the branches stay')
})
test('the host itself deletes what is due, by its own clock',async t=>{
  const time={ahead:0}, {x}=await accepted(t,{clock:()=>Date.now()+time.ahead});await releaseOf(x)
  const {path}=(await bin(x))[0];await looked(x);assert.ok(existsSync(path))
  time.ahead=KEEP+1000;await until(()=>!existsSync(path));await x.restart();assert.deepEqual(await bin(x),[])
})
test('only the owner can empty the recycle area, and only what was on the screen goes',async t=>{
  const {x,term}=await accepted(t);await releaseOf(x);const [item]=await bin(x), body={id:'e1',items:[item.id]}, path='/ui/recycle/empty'
  assert.equal((await call(x.app.origin,'POST',path,{body})).status,401)
  for(const headers of [{},{Authorization:'Bearer '+term.env.MURCOTT_TOKEN}])
    assert.equal((await call(x.app.origin,'POST',path,{body,headers,socketPath:x.app.socket})).status,401,'not a seat on its socket')
  assert.equal((await x.ui.raw('POST',path,{body,headers:{Origin:'http://elsewhere.invalid'}})).status,403)
  for(const items of [undefined,[],'all',[1]]) await assert.rejects(x.ui.post(path,{id:'e2',items}),{code:'bad_request'})
  assert.deepEqual(await x.ui.post(path,{id:'e3',items:['../..','gone']}),{protocol:1,emptied:2},'names of nothing delete nothing')
  assert.ok(existsSync(item.path) && existsSync(x.p.trees))
  await x.ui.post(path,body);assert.equal(existsSync(item.path),false);assert.deepEqual(await bin(x),[])
})
test('a later round has its own terminal in the same folder, and the earlier one is marked',async t=>{
  const x=await boot(t);await make(x);const {cand,term}=await deliver(x,'d1','one\n');assert.equal((await cardOf(x,'d1')).earlier,false)
  await judge(x,'j1',cand,'FAIL');const two=await opened(x,'d2');assert.notEqual(two,term);assert.equal(two.cwd,term.cwd)
  assert.deepEqual([(await cardOf(x,'d1')).earlier,(await cardOf(x,'d2')).earlier],[true,false])
})
