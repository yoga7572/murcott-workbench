import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync,mkdirSync,realpathSync,writeFileSync,appendFileSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { init,append } from '../core/ledger.mjs';
import { pinRoot,initialize,rebuild,setAccess,search,get,listSessions,getContext } from '../sources/index.mjs';

const p='local', owner={project:p,viewer:'owner'}, seat={project:p,viewer:'bob'};
function fixture(t,project=p,bootstrap=()=>{}) {
  const tmp=realpathSync(mkdtempSync(join(tmpdir(),'n4r1-')));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const root=join(tmp,'repo'), ledger=join(tmp,'ledger');mkdirSync(root);bootstrap(root,tmp);
  init(ledger,project,'owner');
  const c={project,owner:'owner',dir:join(tmp,'n4'),roots:[pinRoot(root)],ledger,sources:[]};
  initialize(c,{project,viewer:'owner'});return {tmp,root,c};
}
const desc=(kind,key,more)=>({kind,key,machine:'test',...more});
const pack=rows=>rows.map(row=>JSON.stringify(row)).join('\n')+'\n';
const meta=(id,cwd)=>({type:'session_meta',payload:{id,cwd}});
const turn=cwd=>({type:'turn_context',payload:{cwd}});
const item=(text,timestamp=0)=>({type:'response_item',timestamp,payload:{role:'assistant',
  content:[{type:'output_text',text}]}});
const claude=(sessionId,cwd,text,timestamp=0)=>({sessionId,cwd,timestamp,type:'user',message:{role:'user',content:text}});
function id(c,principal,q) {
  const r=search(c,principal,q);assert.equal(r.total,1,q);return r.hits[0].id;
}
const texts=rows=>rows.map(r=>r.snippet);
test('N4R1 list/window recompute project, session, visible counts, position and masking',t=>{
  const {c,tmp,root}=fixture(t), outside=join(tmp,'repo-second');mkdirSync(outside);
  const file=join(tmp,'codex.jsonl'), privateFile=join(tmp,'claude.jsonl');
  const raw=[
    meta('alpha',root),item('first kept',1),turn(outside),item('foreign between',900),
    turn(root),item('second kept',2),item('go anchor',3),item('rotating value',4),
    item('env shown\nMY_PASSWORD=unit-private',5),
    meta('foreign-session',outside),item('foreign only',999),
    meta('beta',root),item('beta starts',6),
    {...item('explicit foreign',888),cwd:outside},item('beta ends',7)
  ];
  writeFileSync(file,pack(raw));writeFileSync(privateFile,pack([claude('owned',root,'private Claude',8)]));
  c.sources=[desc('codex','cx',{file,share:'project'}),desc('claude','cc',{file:privateFile})];rebuild(c,owner);
  const listed=listSessions(c,seat);
  assert.deepEqual([listed.total,listed.shown,listed.truncated],[2,2,false]);
  assert.deepEqual(listed.sessions.map(x=>[x.kind,x.at,x.count]),[['codex',7,2],['codex',5,5]]);
  assert.equal(listed.sessions[0].latestId,id(c,seat,'beta ends'));
  assert.equal(listSessions(c,owner).total,3);
  assert.equal(listSessions(c,seat,{limit:1}).truncated,true);
  assert.deepEqual(listSessions(c,seat,{limit:0}),{total:2,shown:0,truncated:true,sessions:[]});

  const anchor=id(c,seat,'go anchor'), toDeny=id(c,seat,'second kept'), toDrift=id(c,seat,'rotating value');
  const around=getContext(c,seat,anchor,{before:1,after:2});
  assert.equal(around.status,'OK');assert.equal(around.anchor.id,anchor);
  assert.equal(around.anchor.snippet,'go anchor');
  assert.deepEqual(texts(around.before),['second kept']);
  assert.equal(around.truncatedBefore,true);assert.equal(around.truncatedAfter,false);
  assert.deepEqual(around.after.map(x=>x.id),[toDrift,id(c,seat,'env shown')]);
  assert.equal(around.after[1].masked,true);
  assert.match(around.after[1].snippet,/redacted/);
  assert.ok(!JSON.stringify(around).includes('unit-private'));
  assert.deepEqual(texts(getContext(c,seat,listed.sessions[0].latestId).before),['beta starts']);
  assert.equal(getContext(c,seat,id(c,owner,'private Claude')).status,'DENIED');

  setAccess(c,owner,{id:toDeny,viewer:seat.viewer,allowed:false});
  const again=getContext(c,seat,anchor,{before:1,after:0});
  assert.deepEqual(texts(again.before),['first kept']);assert.equal(again.truncatedBefore,false);
  assert.equal(again.truncatedAfter,true);
  assert.deepEqual(getContext(c,seat,toDeny),{status:'DENIED'});
  assert.equal(listSessions(c,seat).sessions[1].count,4);

  // Change the last source section after the anchor without rebuilding.
  // Old hits fail byte/prefix validation and never contribute phantom groups/counts.
  writeFileSync(file,pack(raw.with(7,item('rotating VALUE',4))));
  assert.deepEqual(getContext(c,seat,toDrift),{status:'CHANGED'});
  const missing=listSessions(c,seat);
  assert.deepEqual(missing.sessions.map(x=>[x.session,x.count]),[[listed.sessions[1].session,2]]);
  const end=getContext(c,seat,anchor,{after:0});assert.equal(end.truncatedAfter,false);assert.deepEqual(end.after,[]);
  appendFileSync(file,pack([item('beta new',10)]));rebuild(c,owner);
  assert.equal(listSessions(c,seat).sessions[0].session,listed.sessions[0].session);
  assert.equal(listSessions(c,seat).sessions[1].session,listed.sessions[1].session);
  assert.equal(getContext(c,seat,anchor).anchor.id,anchor);
  assert.equal(getContext(c,seat,toDeny).status,'DENIED');
});
test('N4R1 does not use cached public text past a blind-review re-dispatch or ungrant',t=>{
  const {c,tmp,root}=fixture(t);
  const put=(actor,kind,name,rest)=>append(c.ledger,c.project,actor,{id:name,task:'t',kind,...rest});
  const say=(actor,name,text)=>put(actor,'say',name,{scope:'main',text});
  say('owner','seed','public start');
  put('owner','rule','rule1',{prev:0,rev:1,void:[],ref:'seed',text:'rule text'});
  const dispatch=(seat,gen,role,line,job)=>put('owner','dispatch','event-'+job,
    {rev:1,gen,role,line,job,seat,...(role==='review'?{target:'c'}:{})});
  dispatch('dev',1,'dev','devline','devjob');
  put('dev','candidate','cand',{rev:1,gen:1,job:'devjob',seat:'dev',cand:'c',ref:'event-devjob',text:'candidate'});
  dispatch('alice',1,'review','alice-line','a1');dispatch('bob',1,'review','bob-line','b1');
  say('alice','peer-note','blind body');say('owner','end','public end');
  const file=join(tmp,'claude.jsonl');writeFileSync(file,pack([claude('peer',root,'blind session text',87)]));
  c.sources=[desc('ledger','events',{task:'t'}),desc('claude','review',{file,anchor:{task:'t',event:'peer-note'}})];
  rebuild(c,owner);
  const start=id(c,seat,'public end'), hidden=id(c,owner,'blind body'), session=id(c,owner,'blind session text');
  const hiddenNow=()=>{
    assert.equal(listSessions(c,seat).total,0);
    assert.deepEqual(getContext(c,seat,session),{status:'DENIED'});
    const win=getContext(c,seat,start,{before:1});
    assert.equal(win.before.length,1);assert.notEqual(win.before[0].id,hidden);
    assert.deepEqual(getContext(c,seat,hidden),{status:'DENIED'});
  };
  const deliver=(job,gen)=>put('bob','receipt','receipt-'+job,
    {rev:1,gen,job,seat:'bob',cand:'c',work:'DONE',text:'submitted'});
  hiddenNow();dispatch('bob',2,'review','bob-line','b2');deliver('b1',1);hiddenNow();
  deliver('b2',2);
  assert.equal(listSessions(c,seat).sessions[0].latestId,session);
  assert.equal(getContext(c,seat,start,{before:1}).before[0].id,hidden);
  put('owner','ungrant','ungrant-peer',{ref:'peer-note',grantee:'bob'});hiddenNow();
  assert.equal(listSessions(c,owner).total,1);
});
test('N4R1 Claude groups, bounded preview, explicit scope, bad identity and project',t=>{
  const {c,root,tmp}=fixture(t), other=fixture(t,'second');
  const file=join(tmp,'claude.jsonl'), extra=join(other.tmp,'extra.jsonl'), wiki=join(tmp,'wiki.md');
  writeFileSync(file,pack([claude('a',root,'alpha mark',1),claude('b',root,'beta mark',5),
    claude('a',root,'long anchor '+'😀'.repeat(200),8)]));
  writeFileSync(extra,pack([claude('a',other.root,'other project',15)]));writeFileSync(wiki,'wiki body');
  c.sources=[desc('claude','claude',{file,share:'project'}),desc('markdown','wiki',{file:wiki,area:'wiki'})];
  other.c.sources=[desc('claude','claude',{file:extra,share:'project'})];
  rebuild(c,owner);rebuild(other.c,{...owner,project:'second'});
  const local=listSessions(c,seat);
  assert.deepEqual(local.sessions.map(s=>s.count),[2,1]);
  const anchor=id(c,seat,'long anchor');
  const win=getContext(c,seat,anchor);
  assert.deepEqual(texts(win.before),['alpha mark']);assert.deepEqual(win.after,[]);
  assert.equal(win.anchor.textTruncated,true);assert.doesNotMatch(win.anchor.snippet,/[\uD800-\uDBFF]$/u);
  assert.match(get(c,seat,anchor).text,/😀{2}/u);
  const both=listSessions(c,owner,{scope:'all',others:[other.c],limit:2});
  assert.deepEqual([both.total,both.shown,both.truncated],[3,2,true]);
  assert.equal(both.sessions[0].project,'second');
  const w=search(c,owner,'wiki body',{scope:'wiki'}).hits[0].id;
  assert.deepEqual(getContext(c,owner,w),{status:'DENIED'});
  assert.deepEqual(getContext(c,owner,w,{scope:'wiki'}).before,[]);
  assert.equal(listSessions(c,owner,{scope:'wiki'}).total,0);
  for(const bad of [undefined,{}, {viewer:'owner'}, {...seat,project:'second'}]) {
    assert.throws(()=>listSessions(c,bad));assert.throws(()=>getContext(c,bad,anchor));
  }
  for(const args of [{scope:'all'}, {scope:'wiki'}, {others:[other.c]}, {limit:501}])
    assert.throws(()=>listSessions(c,seat,args));
  for(const args of [{scope:'all'}, {scope:'wiki'}, {after:-1}, {before:51}, {before:'1'}])
    assert.throws(()=>getContext(c,seat,anchor,args));
});
test('N4R1 Git context uses immutable line order, not a commit message or working file',t=>{
  const run=(repo,tmp,args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',
    env:{PATH:process.env.PATH,HOME:tmp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
      GIT_AUTHOR_NAME:'Test',GIT_AUTHOR_EMAIL:'a@example.invalid',GIT_COMMITTER_NAME:'Test',
      GIT_COMMITTER_EMAIL:'a@example.invalid'},stdio:['ignore','pipe','pipe']});
  const {c,root,tmp}=fixture(t,p,(root,tmp)=>run(root,tmp,['init','-q']));
  const file=join(root,'source.txt');
  writeFileSync(file,Array.from({length:12},(_,i)=>'immutable row '+String(i+1).padStart(2,'0')).join('\n')+'\n');
  run(root,tmp,['add','--','source.txt']);run(root,tmp,['commit','-qm','commit singleton']);
  const commit=run(root,tmp,['rev-parse','HEAD']).trim();
  c.sources=[desc('git','git',{repo:root,path:'source.txt',commit,share:'project'})];rebuild(c,owner);
  writeFileSync(file,'dirty new bytes');
  const ctx=getContext(c,seat,id(c,seat,'immutable row 10'),{before:2,after:1});
  assert.deepEqual(texts(ctx.before),['immutable row 08','immutable row 09']);
  assert.deepEqual(texts(ctx.after),['immutable row 11']);assert.equal(ctx.truncatedAfter,true);
  const one=getContext(c,seat,id(c,seat,'commit singleton'));
  assert.deepEqual([one.before.length,one.after.length,one.truncatedBefore,one.truncatedAfter],[0,0,false,false]);
});
