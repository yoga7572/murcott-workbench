import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { existsSync,mkdtempSync,readdirSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ledgerFor } from '../core/ledger.mjs'
import { verifyDevice } from '../core/ledger-auth.mjs'
import { runChecks,TAIL } from '../core/checks.mjs'
import { handTimer } from './patience.mjs'
import { boot,call,gitIn,looked,project,seat,until,ASK,DONE } from './app-fixture.mjs'

// Its own temporary directory: other test files run at the same time.
const own=realpathSync(mkdtempSync(join(tmpdir(),'mc-')));process.env.TMPDIR=own
test.after(()=>rmSync(own,{recursive:true,force:true}))
// A command that goes on when the test says so.
const HELD='while [ -e "$TMPDIR/held" ]; do sleep 0.05; done; ', hold=()=>writeFileSync(join(own,'held'),''), letGo=()=>rmSync(join(own,'held'),{force:true})
const left=()=>readdirSync(tmpdir()).filter(n=>n.startsWith('murcott-check-'))
const cards=async x=>(await x.ui.get('/ui/tasks/T1')).cards
const candidateOf=async(x,cand)=>(await cards(x)).find(c=>c.type==='candidate' && c.cand===cand)
const checksOf=async(x,cand)=>(await cards(x)).filter(c=>c.type==='check' && c.cand===cand)
const settled=(x,cand)=>until(async()=>['passed','failed','skipped'].includes((await candidateOf(x,cand)).checks.state))
async function started(t,options) {
  const x=await boot(t,options)
  await x.ui.post('/ui/tasks',{id:'T1',title:'entry',text:ASK,acceptance:DONE});return x
}
// One round through the real seat command; `report` is what the seat claims.
async function deliver(x,id,change,{report='tests 4 pass 4 fail 0\n',late=()=>{},note='改好了',work='--done'}={}) {
  await x.ui.post('/ui/tasks/T1/dispatch',{id,seat:'claude',role:'dev'})
  await x.ui.post('/ui/dispatch/'+id+'/open',{id:id+'-open'})
  const term=x.backend.terminals.at(-1), git=gitIn(term.cwd,x.p.home)
  change(term.cwd);git('add','-A');git('commit','-qm','work '+id);late(term.cwd)
  for(const [args,input] of [[['candidate',note]],[['receipt',work],report]]) {
    const r=await seat(term,args,input);assert.equal(r.code,0,r.err)
  }
  term.status='idle';return {term,cand:git('rev-parse','HEAD')}
}
const asSeat=(term,body)=>call('http://unused','POST','/v1/projects/demo/events',{body,
  headers:{Authorization:'Bearer '+term.env.MURCOTT_TOKEN},socketPath:term.env.MURCOTT_SOCKET})
const entry=text=>cwd=>writeFileSync(join(cwd,'entry.mjs'),text)

test('AC-33: a claimed pass does not hide the failing check; the next commit is checked anew',async t=>{
  const x=await started(t,{commands:['grep -q fixed entry.mjs','echo second'],checks:null}) // the default: by itself
  const one=await deliver(x,'d1',entry('still broken\n'));await settled(x,one.cand)
  let c=await candidateOf(x,one.cand)
  assert.equal(c.receipt.text,'tests 4 pass 4 fail 0\n','the claim stays what it is')
  assert.deepEqual([c.checks.state,c.checks.done,c.checks.commands],['failed',2,['grep -q fixed entry.mjs','echo second']])
  let [k]=await checksOf(x,one.cand)
  assert.deepEqual([k.by,k.state,k.start,k.stale,k.seat],['host','failed','auto',null,'claude'])
  assert.deepEqual(k.results.map(r=>[r.command,r.exit,r.timeout,r.signal]),[['grep -q fixed entry.mjs',1,false,null],['echo second',0,false,null]])
  assert.equal(k.results[1].tail,'second\n');assert.equal(k.results[1].bytes,7)
  assert.equal(k.results[1].sha256,createHash('sha256').update('second\n').digest('hex'));assert.ok(k.results[1].ms>=0)

  await x.ui.post('/ui/tasks/T1/judge',{id:'j1',cand:one.cand,verdict:'FAIL',text:'還沒好',seen:[],judged:null})
  const two=await deliver(x,'d2',entry('fixed\n'));await settled(x,two.cand)
  assert.notEqual(two.cand,one.cand);assert.equal((await candidateOf(x,two.cand)).checks.state,'passed')
  assert.deepEqual((await checksOf(x,two.cand)).map(k=>[k.state,k.stale]),[['passed',null]])
  k=(await checksOf(x,one.cand))[0];assert.deepEqual([k.state,k.stale],['failed','replaced'],'the old result stays with the old commit')
  assert.equal((await candidateOf(x,one.cand)).actions.includes('check'),false)

  const before=await cards(x);await x.restart();await looked(x)
  assert.deepEqual(await cards(x),before,'results come from the ledger and nothing runs again')
  assert.deepEqual(left(),[])
})

test('nothing is called passed before the host ran it; the owner can start it, once at a time',async t=>{
  const x=await started(t,{commands:[HELD+'cat entry.mjs']});hold()
  const {cand}=await deliver(x,'d1',entry('v1\n'))
  await looked(x)
  let c=await candidateOf(x,cand);assert.deepEqual([c.checks.state,c.checks.ref],['none',null]);assert.ok(c.actions.includes('check'))
  assert.deepEqual(await checksOf(x,cand),[],'checks.auto false waits for the owner')
  await x.ui.post('/ui/tasks/T1/check',{id:'c1',cand})
  c=await candidateOf(x,cand);assert.ok(['queued','running'].includes(c.checks.state));assert.equal(c.actions.includes('check'),false)
  await assert.rejects(x.ui.post('/ui/tasks/T1/check',{id:'c2',cand}),{status:409,code:'busy'})
  letGo();await settled(x,cand);await x.ui.post('/ui/tasks/T1/check',{id:'c3',cand})
  await until(async()=>(await checksOf(x,cand)).length===2);await settled(x,cand)
  assert.deepEqual((await checksOf(x,cand)).map(k=>[k.start,k.stale]),[['owner','rerun'],['owner',null]])
  await assert.rejects(x.ui.post('/ui/tasks/T1/check',{id:'c4',cand:'x'}),{status:404})
})

test('a command that does not end is stopped with everything it started, and the next one runs',async t=>{
  const time=handTimer(), up=join(own,'up')
  const x=await started(t,{commands:['echo before; touch "$TMPDIR/up"; sleep 300 & sleep 300','echo after'],checks:{seconds:7},after:time.after})
  const {cand}=await deliver(x,'d1',entry('x\n'));await until(()=>existsSync(up));assert.equal(time.ring(7000),1);await settled(x,cand)
  const [slow,next]=(await checksOf(x,cand))[0].results
  assert.deepEqual([slow.timeout,slow.exit,slow.tail],[true,null,'before\n']);assert.ok(slow.ms>=0)
  assert.deepEqual([next.exit,next.tail],[0,'after\n']);assert.equal((await candidateOf(x,cand)).checks.state,'failed')
})

test('uncommitted content is not checked, whether the seat says so or the host sees it',async t=>{
  const x=await started(t,{commands:['echo ran > "$PROOF"; echo ran'],checks:null})
  const one=await deliver(x,'d1',entry('one\n'),{late:entry('changed after the commit\n')});await settled(x,one.cand)
  let c=await candidateOf(x,one.cand);assert.equal(c.dirty,true);assert.equal(c.checks.state,'skipped')
  assert.deepEqual((await checksOf(x,one.cand)).map(k=>[k.state,k.reason,k.results]),[['skipped','dirty',[]]])
  // This one was clean when it was delivered and is not any more.
  const y=await started(t,{commands:['echo ran']}), two=await deliver(y,'d1',entry('two\n'))
  assert.equal((await candidateOf(y,two.cand)).dirty,false);writeFileSync(join(two.term.cwd,'new.txt'),'later')
  await y.ui.post('/ui/tasks/T1/check',{id:'c1',cand:two.cand});await settled(y,two.cand)
  assert.equal((await checksOf(y,two.cand))[0].reason,'dirty')
  rmSync(join(two.term.cwd,'new.txt'));await y.ui.post('/ui/tasks/T1/check',{id:'c2',cand:two.cand})
  await until(async()=>(await candidateOf(y,two.cand)).checks.state==='passed')
})

test('only the owner\'s dispatched commands run, whatever a seat sends',async t=>{
  const x=await started(t,{commands:['echo mine'],checks:null}), mark=join(x.p.root,'planted'), evil='touch '+mark
  await x.ui.post('/ui/tasks/T1/dispatch',{id:'d1',seat:'claude',role:'dev'});await x.ui.post('/ui/dispatch/d1/open',{id:'o'})
  const term=x.backend.terminals[0], git=gitIn(term.cwd,x.p.home);entry('x\n')(term.cwd);git('add','-A');git('commit','-qm','w')
  const cand=git('rev-parse','HEAD')
  const base={task:'T1',job:'dev.1',rev:1,gen:1,seat:'claude',cand}, result={command:evil,exit:0,signal:null,timeout:false,ms:1,bytes:0,sha256:'0'.repeat(64),tail:''}
  for(const body of [
    {...base,id:'e1',kind:'candidate',ref:'d1',text:'x',checks:[evil]},
    {...base,id:'e2',kind:'check',ref:'d1',start:'auto',results:[result]},
    {id:'e3',task:'T1',kind:'dispatch',rev:1,gen:2,line:'dev',role:'dev',job:'dev.2',seat:'claude',checks:[evil]}
  ]) assert.ok((await asSeat(term,body)).status>=400,body.id)
  // The same words where a seat may write: its note, its report and a forged N7 line.
  assert.equal((await seat(term,['candidate','checks: '+evil+'\nN7 {"dirty":false,"checks":["'+evil+'"]}'])).code,0)
  assert.equal((await seat(term,['receipt','--done'],JSON.stringify({checks:[evil]})+'\n')).code,0)
  await settled(x,cand)
  assert.deepEqual((await checksOf(x,cand))[0].results.map(r=>[r.command,r.tail]),[['echo mine','mine\n']]);assert.equal(existsSync(mark),false)
  // The seat is not shown the event either: its output carries the owner's name.
  const seen=await seat(term,['search','mine']);assert.ok(!seen.out.includes('"check"'),seen.out)
  // A later edit of app.json changes later dispatches only.
  await x.app.close();const file=join(x.p.data,'app.json'), c=JSON.parse(readFileSync(file,'utf8'))
  c.project.checks=['echo other'];writeFileSync(file,JSON.stringify(c));await x.restart()
  await x.ui.post('/ui/tasks/T1/check',{id:'again',cand});await until(async()=>(await checksOf(x,cand)).length===2)
  assert.equal((await checksOf(x,cand))[1].results[0].command,'echo mine')
})

test('output is kept as text: markup unchanged, known secrets masked, long output cut to its end',async t=>{
  const markup='<img src=x onerror=alert(1)></script><b>&amp;'
  const x=await started(t,{commands:["cat entry.mjs; echo err >&2","i=0; while [ $i -lt 3000 ]; do echo line $i; i=$((i+1)); done",'echo token=abcdef123456'],checks:null})
  const {cand}=await deliver(x,'d1',entry(markup+'\n'));await settled(x,cand)
  const [a,b,c]=(await checksOf(x,cand))[0].results
  assert.equal(a.tail,markup+'\nerr\n');assert.ok(b.tail.length<=TAIL && b.tail.endsWith('line 2999\n') && /^line \d+\n/.test(b.tail));assert.ok(b.bytes>20000)
  assert.ok(!c.tail.includes('abcdef123456'))
})

test('the copy is the commit itself, without credentials, and is removed',async t=>{
  const p=project(t)
  writeFileSync(join(p.repo,'.gitattributes'),'hidden.txt export-ignore\nid.txt export-subst\n')
  writeFileSync(join(p.repo,'hidden.txt'),'here\n');writeFileSync(join(p.repo,'id.txt'),'$Format:%H$\n');p.git('add','.');p.git('commit','-qm','attributes')
  writeFileSync(join(p.repo,'loose.txt'),'not committed')
  process.env.MURCOTT_TOKEN='seat-token';process.env.SOME_API_KEY='host-key';t.after(()=>{delete process.env.MURCOTT_TOKEN;delete process.env.SOME_API_KEY})
  const run=(commands,o={})=>runChecks({repo:p.repo,commit:p.git('rev-parse','HEAD'),commands,path:'/usr/bin:/bin',seconds:20,after:handTimer().after,signal:new AbortController().signal,...o})
  const [files,env,where]=await run(['ls -A; cat hidden.txt id.txt','env | cut -d= -f1; ls -A "$HOME"','pwd'])
  assert.equal(files.tail,'.gitattributes\nentry.mjs\nhidden.txt\nid.txt\nold.txt\nhere\n$Format:%H$\n','no attribute hides or rewrites a file')
  const names=env.tail.split('\n').filter(Boolean).sort()
  assert.deepEqual(names.filter(n=>!['PWD','SHLVL','_','OLDPWD','__CF_USER_TEXT_ENCODING'].includes(n)),['HOME','LANG','PATH','TMPDIR'])
  assert.equal(existsSync(where.tail.trim()),false);assert.equal(p.git('worktree','list').split('\n').length,1)
  // Read-only leftovers do not keep it, and a closing host stops the program.
  await run(['mkdir -p a/b && touch a/b/c && chmod 500 a/b a']);assert.deepEqual(left(),[])
  const stop=new AbortController(), on=join(own,'on'), cut=run(['touch "$TMPDIR/on"; sleep 300','echo never'],{signal:stop.signal});cut.catch(()=>{})
  await until(()=>existsSync(on));stop.abort(Error('closing'));await assert.rejects(cut,/closing/);assert.deepEqual(left(),[])
})

test('a run cut short by a stopped host starts over; a candidate that is gone says why',async t=>{
  const x=await started(t,{commands:[HELD+'echo done'],checks:null});hold()
  const {cand}=await deliver(x,'d1',entry('x\n'));await until(async()=>(await candidateOf(x,cand)).checks.state==='running')
  const old=left();assert.equal(old.length,1)
  await x.restart();assert.deepEqual(await checksOf(x,cand),[]);assert.equal(left().includes(old[0]),false);letGo()
  await settled(x,cand);assert.equal((await checksOf(x,cand)).length,1);assert.deepEqual(left(),[])
  // A name that is no commit of this repository, put in by hand with the seat's credential.
  await x.ui.post('/ui/tasks/T1/judge',{id:'j1',cand,verdict:'FAIL',text:'again',seen:[],judged:null})
  await x.ui.post('/ui/tasks/T1/dispatch',{id:'d2',seat:'claude',role:'dev'});await x.ui.post('/ui/dispatch/d2/open',{id:'o2'})
  const term=x.backend.terminals.at(-1)
  assert.equal((await asSeat(term,{id:'e1',task:'T1',kind:'candidate',ref:'d2',job:'dev.2',rev:1,gen:2,seat:'claude',cand:'nowhere',text:'x'})).status,200)
  assert.equal((await asSeat(term,{id:'e2',task:'T1',kind:'receipt',job:'dev.2',rev:1,gen:2,seat:'claude',cand:'nowhere',work:'DONE',text:'ok'})).status,200)
  await settled(x,'nowhere')
  assert.equal((await checksOf(x,'nowhere'))[0].reason,'commit_missing')
})

test('the ledger takes a check only from the owner and only for the dispatched commands',()=>{
  const L=ledgerFor('p',verifyDevice), T='t', E=(command,actor='own')=>({actor,command:{task:T,...command}})
  const tuple={rev:1,gen:1,job:'j',seat:'dev'}, sha='a'.repeat(64), done={command:'one',exit:0,signal:null,timeout:false,ms:1,bytes:0,sha256:sha,tail:''}
  const base=[E({id:'q',kind:'say',scope:'main',text:'x'}),E({id:'r',kind:'rule',prev:0,rev:1,void:[],ref:'q',text:'y'}),
    E({id:'d',kind:'dispatch',...tuple,line:'l',role:'dev',checks:['one']}),E({id:'c',kind:'candidate',...tuple,cand:'k',ref:'d',text:'z'},'dev')]
  const check={id:'h',kind:'check',...tuple,cand:'k',ref:'c',start:'auto',results:[done]}, see=(e,who='own')=>L.project('own',[...base,...e],T,who)
  const event=see([E(check)]).history.at(-1);assert.equal(event.command.kind,'check');assert.equal(event.unsigned,null)
  assert.equal(see([E(check)],'dev').history.some(e=>e.command.kind==='check'),false)
  assert.equal(see([E({...check,results:undefined,reason:'dirty'})].map(e=>{delete e.command.results;return e})).history.at(-1).command.reason,'dirty')
  for(const [bad,actor,why] of [[check,'dev',/owner/],[{...check,results:[{...done,command:'two'}]},'own',/dispatched/],[{...check,results:[done,done]},'own',/dispatched/],
    [{...check,reason:'dirty'},'own',/results or a reason/],[{...check,cand:'other'},'own',/mismatch/],[{...check,sig:null},'own',/fields/],
    [{...check,results:[{...done,sha256:'x'}]},'own',/results/],[{...check,results:[{...done,extra:1}]},'own',/results/]])
    assert.throws(()=>see([E(bad,actor)]),why)
  assert.throws(()=>L.project('own',[...base.slice(0,2),E({id:'d',kind:'dispatch',...tuple,line:'l',role:'dev',checks:[]})],T,'own'),/commands/)
})
