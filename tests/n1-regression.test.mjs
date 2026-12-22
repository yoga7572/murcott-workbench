import test from 'node:test'
import assert from 'node:assert/strict'
import {mkdtempSync,rmSync,readFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {spawnSync} from 'node:child_process'
import {project,append,show,event} from '../core/ledger.mjs'
import {brief,search,room,demo} from '../core/room.mjs'
import {panelLocales,panelStrings} from '../mods/workbench/locale.mjs'
import {WORKBENCH_MODULE,WORKBENCH_DATA_DIR} from '../mods/workbench/product.mjs'

const O='product', T='t'
function sample(){
  const events=[]
  const put=(actor,id,kind,fields)=>events.push({actor,command:{task:T,id,kind,...fields}})
  const msg=(who,id,text=id)=>put(who,id,'say',{scope:'main',text})
  const rule=(rev,voided=[],ref='q')=>put(O,'v'+rev,'rule',{rev,prev:rev-1,void:voided,ref,text:'scope '+rev})
  const assign=(job,seat,line,gen,role,target,rev=1,reuse)=>{
    const d={job,seat,gen,rev}
    put(O,'dispatch:'+job,'dispatch',{...d,line,role,...(role==='review'?{target}:{}),...(reuse?{reuse}:{})})
    return d
  }
  const build=(d,c)=>put(d.seat,'build:'+d.job,'candidate',{...d,cand:c,ref:'dispatch:'+d.job,text:'build'})
  const submit=(d,c)=>put(d.seat,'receipt:'+d.job,'receipt',{...d,cand:c,work:'DONE',text:'report'})
  const ex=(d,c,tuple=false,id='ex')=>put(d.seat,id,'counter',
    {...(tuple?d:{}),cand:c,ref:'q',text:'secret counter'})
  const judge=(d,c,id,verdict,ref='receipt:'+d.job)=>put(O,id,'judge',
    {...d,cand:c,receipt:'receipt:'+d.job,verdict,ref,text:'acceptance explanation'})
  const state=(v=O)=>project(O,events,T,v)
  const summary=(v=O)=>brief(state(v),v)
  msg(O,'q');rule(1)
  const d=assign('d','dev','build',1,'dev');build(d,'x');submit(d,'x')
  const audit=(id,who,line=id,gen=1,c='x',rev=1)=>assign(id,who,line,gen,'review',c,rev)
  return {events,put,msg,rule,assign,build,submit,ex,judge,state,summary,audit,d}
}
const has=(s,id)=>s.history.some(e=>e.command.id===id)
const byId=(s,id)=>s.history.find(e=>e.command.id===id)
function local(t){
  const r=mkdtempSync(join(tmpdir(),'n1-'));t.after(()=>rmSync(r,{recursive:true,force:true}))
  const dir=join(r,'db');demo(dir)
  const args=[dir,'demo','export']
  const put=(who,id,kind,fields)=>append(dir,'demo',who,{task:'export',id,kind,...fields})
  return {dir,args,put}
}
for(const mode of ['replace','void-reassign','file-then-reassign']){
  test('P1-1 receipt belongs to the live job: '+mode,()=>{
    const h=sample(),a=h.audit('a','A'),b=h.audit('b','B')
    h.ex(a,'x',true);h.submit(a,'x')
    if(mode==='file-then-reassign'){h.submit(b,'x');assert.ok(has(h.state('B'),'ex'))}
    if(mode==='void-reassign'){h.rule(2,['b']); assert.equal(has(h.state('B'),'ex'),false)}
    const b2=h.audit('b2','B','b',2,'x',mode==='void-reassign'?2:1)
    if(mode!=='file-then-reassign')h.submit(b,'x')
    for(const id of ['ex','receipt:a'])assert.equal(has(h.state('B'),id),false)
    h.submit(b2,'x')
    for(const id of ['ex','receipt:a'])assert.equal(has(h.state('B'),id),true)
  })
}
test('P1-1 two live seats held by one viewer: a pending commission still locks x',()=>{
  const h=sample(),a=h.audit('a','A'),b=h.audit('b','B'),b2=h.audit('bb','B')
  h.ex(a,'x');h.submit(b,'x');assert.ok(!has(h.state('B'),'ex'))
  h.submit(b2,'x');assert.ok(has(h.state('B'),'ex'))
})
test('P1-2 fixed viewer on view, note, brief, direct get and CLI; no write on invalid args',t=>{
  const {args,put}=local(t)
  put(O,'bjob','dispatch',{rev:1,gen:1,job:'b',seat:'B',line:'other',role:'review',target:'csv-v1'})
  assert.throws(()=>room('get',...args,'ex1','B'),/not visible/)
  assert.equal(room('view',...args,'123','B').total,0)
  const reply=room('note',...args,'hello','B')
  assert.ok(!reply.messages.some(e=>e.id==='ex1'))
  assert.equal(reply.messages.find(e=>e.text==='hello').actor,'B')
  assert.equal(reply.brief.hiddenCount,null)
  const full=()=>show(...args,O),count=full().history.length
  const ledgerCLI=fileURLToPath(new URL('../core/ledger.mjs',import.meta.url))
  const roomCLI=fileURLToPath(new URL('../core/room.mjs',import.meta.url))
  for(const [f,cli,argv] of [
    [show,ledgerCLI,['show',...args]], [event,ledgerCLI,['get',...args,'q1']],
    ...[['brief'],['view','123'],['get','q1'],['note','no-write']].map(([op,...tail])=>
      [(...a)=>room(op,...a),roomCLI,[op,...args,...tail]])]){
    for(const v of [[],[''],[O,'extra']]){
      const input=argv.slice(1).concat(v)
      assert.throws(()=>f(...input))
      const result=spawnSync(process.execPath,[cli,...argv,...v],{encoding:'utf8'})
      assert.notEqual(result.status,0);assert.equal(result.stdout,'')
    }
  }
  assert.equal(full().history.length,count)
  for(const v of [[],[''],[O,'extra']])assert.throws(()=>project(O,[],T,...v))
  for(const fn of [brief,search])for(const v of [[],[''],['B']])assert.throws(()=>fn(full(),...v))
  assert.throws(()=>brief(full(),O,1));assert.throws(()=>search(full(),O,'',1,2))
})
test('P1-3 speech, public-root question, multi-hop quotes and fact-only owner decisions',()=>{
  const h=sample()
  h.msg('A','before')
  const a=h.audit('a','A');h.audit('b','B')
  h.msg('A','lobby','SENSITIVE-A');h.put('A','ask','ask',{ref:'build:d',text:'SENSITIVE-Q'})
  h.ex(a,'x');h.put('guest','quote','reply',{ref:'ask',text:'SENSITIVE-R'})
  h.put('guest','echo','reply',{ref:'quote',text:'SENSITIVE-E'})
  const d2=h.assign('d2','dev2','side',1,'dev');h.build(d2,'y');h.submit(d2,'y')
  h.judge(h.d,'x','fail','FAIL','ex');h.judge(d2,'y','failY','FAIL','ex')
  h.rule(2,[],'echo')
  h.put('guest','quote-owner','reply',{ref:'fail',text:'SENSITIVE-J'})
  const s=h.state('B')
  assert.ok(has(s,'before'))
  for(const id of ['lobby','ask','ex','quote','echo','fail','quote-owner'])assert.ok(!has(s,id),id)
  const fail=byId(s,'failY'),v2=byId(s,'v2')
  assert.ok(fail.redacted);assert.ok(!('text' in fail.command));assert.ok(!('ref' in fail.command))
  assert.ok(!v2.redacted);assert.equal(v2.command.text,'scope 2');assert.ok(!('ref' in v2.command))
  assert.equal(fail.command.verdict,'FAIL')
  assert.equal(s.hiddenCount,null);assert.equal(s.redactedCount,null)
  assert.deepEqual(s.lines.filter(l=>l.role==='dev').map(l=>[l.candidate,l.verdict]),[['x','HIDDEN'],['y','FAIL']])
  const b=brief(s,'B')
  assert.equal(b.currentRule.text,'scope 2');assert.equal(b.review.verdict,'FAIL')
  assert.equal(search(s,'B','SENSITIVE').total,0)
  assert.ok(!JSON.stringify(s).includes('secret counter'))
  assert.equal(h.state().hiddenCount,0)
})
test('P1-4a whole briefs differ when only the candidate of the finding changes',()=>{
  function take(c){
    const h=sample();h.audit('ax','A')
    const d2=h.assign('d2','dev','build',2,'dev');h.build(d2,'y');h.submit(d2,'y')
    h.audit('ay','A','y-audit',1,'y');h.ex({seat:'A'},c)
    h.judge(d2,'y','pass','PASS');return h.summary()
  }
  const x=take('x'),y=take('y')
  assert.notDeepEqual(x,y)
  assert.equal(x.byOtherCandidate[0].reviewerCounterexamples[0].cand,'x')
  assert.deepEqual(y.reviewerCounterexamples.map(e=>[e.cand,e.line,e.job,e.dispatchRevision]),[['y','y-audit','ay',1]])
})
test('P1-4b whole briefs distinguish previous failure on x vs y even where y passes',()=>{
  function take(first){
    const h=sample();if(first)h.judge(h.d,'x','no','FAIL')
    const d2=h.assign('d2','dev','build',2,'dev');h.build(d2,'y');h.submit(d2,'y')
    if(!first)h.judge(d2,'y','no','FAIL')
    h.judge(d2,'y','yes','PASS','no')
    return h.summary()
  }
  const x=take(true),y=take(false);assert.notDeepEqual(x,y)
  assert.deepEqual([x.previousFailure.cand,x.previousFailure.job],['x','d'])
  assert.deepEqual([y.previousFailure.cand,y.previousFailure.job],['y','d2'])
})
test('P2-1 void uses jobs, suggests the correct one; aliases rejected in both directions',()=>{
  for(const mode of ['void','id-as-job','job-as-id']){
    const h=sample();h.audit('review-1','A')
    h.events.at(-1).command.id='audit1'
    if(mode==='void'){h.rule(2,['audit1']);assert.throws(()=>h.state(),/job "review-1".*id "audit1"/)}
    else{
      h.audit(mode==='id-as-job'?'audit1':'another','B','other')
      if(mode==='job-as-id')h.events.at(-1).command.id='review-1'
      assert.throws(()=>h.state(),/collides/)
    }
  }
})
test('P2-2 tupleless finding is tied to the original commission even after replacement',()=>{
  const h=sample(),a=h.audit('a','A')
  h.ex(a,'x',false,'early');h.audit('b','B','a',2);h.ex(a,'x',false,'late')
  const b=h.summary()
  for(const r of b.reviewerCounterexamples){
    assert.deepEqual([r.actor,r.job,r.cand,r.line,r.commissioned,r.obsolete],['A','a','x','a',true,false])
  }
  assert.deepEqual(b.reviewerCounterexamples.map(r=>r.id),['early','late'])
  const a2=h.audit('a2','A','a',3);h.ex(a2,'x',false,'new')
  assert.deepEqual(h.summary().reviewerCounterexamples.map(r=>[r.job,r.id]),[['a','early'],['a','late'],['a2','new']])
})
test('P2-3 comparing whole briefs, record revision and job revision are distinct',()=>{
  function take(before){
    const h=sample(),a=h.audit('a','A');if(!before)h.rule(2)
    h.submit(a,'x');h.ex(a,'x');if(before)h.rule(2)
    h.judge(h.d,'x','ok','PASS')
    return h.summary()
  }
  const a=take(true),b=take(false);assert.notDeepEqual(a,b)
  for(const field of ['reviewReceipts','reviewerCounterexamples']){
    assert.deepEqual([a[field][0].predatesRule,a[field][0].revision],[true,1])
    assert.deepEqual([b[field][0].predatesRule,b[field][0].revision],[false,2])
  }
  assert.ok(a.lines.every(l=>l.revision===1))
  assert.deepEqual([a.review.predatesRule,a.review.dispatchPredatesRule],[false,true])
})
test('P2-4 declaring reuse alone neither revives x nor survives delivery of y',()=>{
  const h=sample()
  h.ex({seat:'visitor'},'x');const d2=h.assign('d2','dev','build',2,'dev',null,1,'x')
  assert.ok(byId(h.state(),'ex').obsolete)
  h.build(d2,'y');const s=h.state()
  assert.equal(s.candidate,'y');assert.ok(byId(s,'ex').obsolete)
  assert.equal(h.summary().byOtherCandidate[0].otherCounterexamples[0].cand,'x')
  assert.deepEqual(h.summary().counterexamples,[])
})
test('P2-5 a hidden omitted-tuple finding leaves the whole brief of a blind reviewer unchanged',()=>{
  function take(withEx){
    const h=sample(),a=h.audit('a','A')
    if(withEx)h.ex(a,'x')
    h.audit('b','B','a',2)
    return h.summary('B')
  }
  assert.deepEqual(take(true),take(false))
})
test('search: positive integral limit, exact total at and above 51, zero never removes cap',()=>{
  const h=sample()
  for(let i=0;i<51;i++)h.msg('reader','msg'+i,'两字 --flag:value')
  const s=h.state()
  for(const n of [0,-1,1.5,Infinity,NaN,undefined,null,'2',Number.MAX_SAFE_INTEGER+1])
    assert.throws(()=>search(s,O,'两字',n),/positive integer/)
  for(const q of ['两字','--flag:value']){
    for(const [limit,n] of [[1,1],[50,50],[51,51],[100,51]]){
      const r=search(s,O,q,limit);assert.deepEqual([r.total,r.shown,r.truncated],[51,n,n<51])
    }
    assert.equal(search(s,O,q).shown,25)
  }
})
test('candidate uniqueness is task-local; project projection returns protocol on empty task',()=>{
  const h=sample()
  const copy=h.events.map(e=>({actor:e.actor,command:{...e.command,task:'t2',id:'z'+e.command.id,
    ...(e.command.ref?{ref:'z'+e.command.ref}:{})}}))
  assert.equal(project(O,[...h.events,...copy],'t2',O).candidate,'x')
  assert.equal(project(O,h.events,'missing',O).protocol,5)
})
function mountPanel(bound,exec){
  const source=readFileSync(new URL('../mods/workbench/main.js',import.meta.url),'utf8')
  // Replace imports with a host adapter, then execute real init, refresh,
  // rendering and post. The demo case takes props from demo.py, not a fixture.
  const code=source.replace(/^import .+$/gm,'').replace('export default class','return class')
  const rendered=[]
  const view=()=>new Proxy({}, {get:(_, key)=>(...args)=>{
    if(key==='child' && typeof args[0]==='string')rendered.push(args[0])
    if(key==='when' && args[0])args[1](view())
    return view()
  }})
  const InputState={new:()=>{
    let value=''
    return {on(){},value:()=>value,set_value:v=>{value=v}}
  }}
  const Panel=Function('View','appHome','exec','props','checking','InputState','panelStrings',
    'WORKBENCH_MODULE','WORKBENCH_DATA_DIR','theme','div','h_flex','v_flex','Input',code)(
    class{},()=>'/demo',exec,()=>bound,()=>false,InputState,panelStrings,
    WORKBENCH_MODULE,WORKBENCH_DATA_DIR,()=>({}),view,view,view,{new:view})
  const panel=new Panel()
  const cx={notify(){},spawn(f){this.done=f(this)}}
  panel.init(null,cx)
  return {panel,cx,render:()=>{rendered.length=0;panel.render();return [...rendered]}}
}
test('workbench passes bound project and viewer through the actual refresh argv',async ()=>{
  const calls=[]
  const {panel,cx}=mountPanel({task:'export',project:'example',viewer:'B'},
    async(cmd,args)=>{calls.push([cmd,args]);return {code:0,stdout:'{}'}})
  await cx.done
  panel.input.set_value('message');panel.post(cx);await cx.done
  const prefix=['/demo/mods/workbench/room.mjs']
  assert.deepEqual(calls,[
    ['node',[...prefix,'view','/demo/workbench-data','example','export','','B']],
    ['node',[...prefix,'note','/demo/workbench-data','example','export','message','B']]])
  panel.viewer='';panel.refresh(cx);assert.equal(calls.length,2)
})
test('demo.py tab.new supplies a non-owner viewer through the panel to the real room',async t=>{
  const {put,args:db}=local(t)
  const py=readFileSync(new URL('../tools/demo.py',import.meta.url),'utf8')
  const launch=py.match(/^\s*tab = command\("tab\.new", mod="workbench",[^\r\n]*\bprops=(\{[^\r\n]*\})\)\s*$/m)
  assert.ok(launch,'demo.py must open the workbench with explicit props')
  const bound=JSON.parse(launch[1])
  assert.deepEqual([bound.project,bound.viewer,bound.task],['demo','reviewer','export'])
  assert.notEqual(bound.viewer,O)
  put(O,'peer-job','dispatch',{rev:1,gen:1,job:'peer-1',seat:'peer',line:'peer',role:'review',target:'csv-v1'})
  put('peer','peer-ex','counter',{cand:'csv-v1',ref:'c1',text:'peer-only finding'})
  const requests=[]
  const {panel,cx,render}=mountPanel(bound,async(_,argv)=>{
    const [path,op,dir,project,task,term,viewer]=argv
    assert.equal(path,'/demo/mods/workbench/room.mjs')
    assert.equal(dir,'/demo/workbench-data')
    requests.push([op,project,task,term,viewer])
    // Only translate the adapter's fictional path to the private test fixture;
    // use the actual room operation and identity unchanged.
    return {code:0,stdout:JSON.stringify(room(op,db[0],project,task,term,viewer))}
  })
  await cx.done
  assert.equal(panel.status,'ready')
  assert.equal(panel.data.brief.viewer,'reviewer')
  // The demo reviewer has submitted, so it reads as a peer, not as the owner.
  assert.equal(panel.data.brief.hiddenCount,0)
  assert.ok(panel.data.messages.some(m=>m.id==='peer-ex'))
  assert.ok(panel.data.messages.some(m=>m.id==='ex1'))
  assert.ok(render().includes(panel.ui.acceptance(panel.ui.verdict.FAIL)))
  panel.input.set_value('demo note');panel.post(cx);await cx.done
  assert.equal(panel.data.messages[0].actor,'reviewer')
  assert.deepEqual(requests,[
    ['view','demo','export','','reviewer'],
    ['note','demo','export','demo note','reviewer']])
})
test('unbound or invalid launcher props never read; rendered status is not loading', async()=>{
  for(const props of [{task:'export'}, {project:'demo',viewer:' '}, {viewer:'reviewer'}]){
    let calls=0
    const {panel,cx,render}=mountPanel({...props,locale:'en'},async()=>{calls++;return {code:0,stdout:'{}'}})
    await cx.done
    assert.equal(calls,0)
    assert.equal(panel.status,'unbound')
    assert.ok(render().includes('Cannot read: missing identity'))
    assert.ok(!render().includes('Reading'))
  }
  const {panel,cx,render}=mountPanel({project:'demo',viewer:'reviewer',locale:'zh-TW'},async()=>({code:1}))
  await cx.done
  assert.equal(panel.status,'error')
  assert.ok(render().includes('讀取失敗'))
  assert.ok(!render().includes('讀取中'))
})
test('all three panel locales cover the same UI keys and format values',()=>{
  assert.deepEqual(panelLocales,['zh-CN','zh-TW','en'])
  const shape=d=>Object.entries(d).map(([key,value])=>[key,typeof value==='object'?shape(value):typeof value])
  for(const locale of panelLocales)assert.deepEqual(shape(panelStrings(locale)),shape(panelStrings('en')))
  assert.equal(panelStrings('unknown'),panelStrings('zh-CN'))
  assert.equal(panelStrings('en').hiddenCount(1),'1 record is fully or partly hidden')
  assert.equal(panelStrings('en').kind.aside,'Aside')
  assert.equal(panelStrings('zh-TW').ruleVersion(2),'裁決 v2')
})
