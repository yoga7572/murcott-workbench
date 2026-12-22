import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync,mkdirSync,realpathSync,writeFileSync,readFileSync,unlinkSync,renameSync,
  rmSync,symlinkSync,appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { init,append } from '../core/ledger.mjs';
import { pinRoot,captureTerminal,initialize,rebuild,get,search,setAccess,builtins } from '../sources/index.mjs';

const sha='abcde'.repeat(8), own={project:'p',viewer:'owner'}, bot={project:'p',viewer:'b'};
const opts=(kind,key,more)=>({kind,key,machine:'test',...more});
function fixture(t,project='p',setup=()=>[]) {
  const tmp=realpathSync(mkdtempSync(join(tmpdir(),'n4-')));
  t.after(()=>rmSync(tmp,{recursive:true,force:true}));
  const root=join(tmp,'repo'), ledger=join(tmp,'ledger');mkdirSync(root);
  init(ledger,project,'owner');
  const extra=setup({tmp,root});
  const c={project,owner:'owner',dir:join(tmp,'n4'),roots:[root,...extra].map(pinRoot),ledger,cas:join(tmp,'cas'),sources:[]};
  initialize(c,{project,viewer:'owner'});return {tmp,root,c};
}
const find=(c,p,q,options)=>{const r=search(c,p,q,options);assert.equal(r.total,1);return r.hits[0];};
function say(c,id,text,actor='owner') {append(c.ledger,c.project,actor,{id,task:'t',kind:'say',scope:'main',text});}
function jsonl(file,rows) { writeFileSync(file,rows.map(x=>JSON.stringify(x)).join('\n')+'\n'); }
const md=(key,file,more={})=>opts('markdown',key,{area:'meta-harness',file,share:'project',...more});
test('AC-14: hand-in original, not its 50 later references; fresh handle, literal counts and limits',t=>{
  const {c}=fixture(t);let called=0;const text='执行 校验 --feature-flag "a-b"\n保留末尾换行\n';
  const hash=captureTerminal(c,own,()=>{called++;return text;});assert.equal(called,1);
  assert.equal(captureTerminal(c,own,()=>text),hash);
  assert.deepEqual(Object.keys(builtins).sort(),['claude','codex','git','ledger','markdown','terminal']);
  c.sources=[opts('terminal','HANDIN',{cas:c.cas,hash,commit:sha,author:'worker',at:17,share:'project'}),
    opts('ledger','log',{task:'t'})];rebuild(c,own);
  const {id}=find(c,bot,'--feature-flag');
  for(let i=0;i<50;i++) say(c,'msg'+i,'看编号 '+id);
  rebuild(c,own);
  const copy=structuredClone(c), x=get(copy,bot,id);
  assert.equal(x.status,'OK');assert.equal(x.text,text);assert.equal(x.author,'worker');
  assert.equal(x.at,17);assert.equal(x.version,sha);assert.equal(x.location.hash,hash);
  const r=search(copy,bot,id,{limit:7});
  assert.deepEqual([r.total,r.shown,r.truncated],[51,7,true]);assert.equal(r.hits[0].id,id);
  for(const q of ['校验','--feature-flag','"a-b"','执行']) assert.equal(find(copy,bot,q).id,id);
  assert.equal(search(copy,bot,'nope OR --feature-flag').total,0);
  assert.deepEqual(search(copy,bot,id,{limit:0}),{total:51,shown:0,truncated:true,hits:[]});
  writeFileSync(join(c.cas,hash),'altered');
  assert.equal(get(c,bot,id).status,'CHANGED');assert.equal(search(c,bot,'--feature-flag').total,0);
  unlinkSync(join(c.cas,hash));assert.equal(get(c,bot,id).status,'MISSING');
});
test('AC-15: each CLI record, realpath boundaries, inherited turns, partial lines and actual disk redaction',t=>{
  const {c,tmp,root}=fixture(t,'p',({tmp})=>{const work=join(tmp,'tree'),link=join(tmp,'wt-link');
    mkdirSync(work);symlinkSync(work,link,'dir');return [link];});
  const link=join(tmp,'wt-link'),other=join(tmp,'repo-two');mkdirSync(other);symlinkSync(other,join(root,'escape'),'dir');
  const a=join(tmp,'claude.jsonl'), b=join(tmp,'codex.jsonl'),stamp='2026-01-02T03:04:05Z';
  const value='unusual-private-value', value2='uppercase-proxy-value';
  const msg=(cwd,text)=>({cwd,type:'assistant',timestamp:stamp,uuid:'u',message:{role:'assistant',content:[{type:'text',text}]}});
  jsonl(a,[msg(root,'in-claude\nSERVICE_TOKEN_VALUE="'+value+'"\nAuthorization: Custom '+value2),
    msg(other,'sibling-secret'),msg(join(root,'escape'),'escape-secret'),msg(link,'in-worktree'),
    {type:'user',content:'no-cwd'},msg(other,'other-final')]);
  const meta=cwd=>({type:'session_meta',payload:{id:'s',cwd}}),turn=cwd=>({type:'turn_context',payload:{cwd}});
  const item=text=>({type:'response_item',timestamp:stamp,payload:{type:'message',role:'assistant',
    content:[{type:'output_text',text}]}});
  jsonl(b,[meta(root),item('turn-one'),turn(other),item('outside-turn'),turn(link),item('turn-three'),
    {...item('explicit-out'),cwd:other},turn(null),item('missing-context'),meta(other),item('other-session')]);
  appendFileSync(b,'{malformed}\n'+JSON.stringify(item('must-not-inherit'))+'\n');
  c.sources=[opts('claude','cc',{file:a,share:'project'}),opts('codex','cx',{file:b,share:'project'})];rebuild(c,own);
  for(const q of ['sibling-secret','escape-secret','other-final','outside-turn','missing-context',
    'explicit-out','no-cwd','other-session','must-not-inherit',value,value2])
    assert.equal(search(c,own,q).total,0,q);
  for(const q of ['in-worktree','turn-one','turn-three']) {const h=find(c,bot,q);assert.ok(get(c,bot,h.id).text.includes(q));}
  const h=find(c,bot,'in-claude'), got=get(c,bot,h.id);
  assert.equal(got.masked,true);assert.match(got.text,/redacted/);assert.ok(!got.text.includes(value));
  assert.equal(got.location.file,a);assert.deepEqual([got.location.line,got.location.offset],[1,0]);
  assert.equal(got.at,Date.parse(stamp)); assert.equal(got.version,'u');
  const bytes=readFileSync(join(c.dir,'index.sqlite'));for(const key of [value,value2,'sibling-secret','outside-turn'])
    assert.ok(!bytes.includes(Buffer.from(key)),key);
  setAccess(c,own,{id:h.id,viewer:'b',allowed:false});
  unlinkSync(join(c.dir,'index.sqlite'));rebuild(c,own);
  assert.equal(get(c,bot,h.id).status,'DENIED');assert.equal(search(c,bot,'in-claude').total,0);
  assert.equal(get(c,own,h.id).status,'OK');assert.throws(()=>setAccess(c,bot,{id:h.id,viewer:'b',allowed:true}));
  setAccess(c,own,{id:h.id,viewer:'*',allowed:false});assert.equal(get(c,own,h.id).status,'DENIED');
  setAccess(c,own,{id:h.id,viewer:'*',allowed:true});assert.equal(get(c,bot,h.id).status,'DENIED');
  const before=find(c,own,'turn-one');jsonl(b,[meta(other),item('turn-one')]);
  assert.equal(get(c,own,before.id).status,'CHANGED');assert.equal(search(c,own,'turn-one').total,0);
});
test('read actual FTS schema, emoji code points, quotes and operators, sort; rollback invalid rebuild',t=>{
  const {c,tmp}=fixture(t);const file=join(tmp,'text.md'),other=join(tmp,'other.md');
  writeFileSync(file,'😀界語 "x" abc"def OR NOT x-y abc_def 100%');
  writeFileSync(other,'😀界語 x-y');
  c.sources=[md('one',file,{at:1}),md('two',other,{at:2})];rebuild(c,own);
  const db=new DatabaseSync(join(c.dir,'index.sqlite'),{readOnly:true});
  try {assert.match(db.prepare("select sql from sqlite_master where name='words'").get().sql,/fts5.*trigram/i);}
  finally {db.close();}
  for(const q of ['😀','😀界','😀界語','x-y']) {
    const r=search(c,own,q);assert.equal(r.total,2,q);assert.equal(r.hits[0].at,2);}
  for(const q of ['"x"','abc"def',' OR ','_','100%']) assert.equal(find(c,own,q).at,1);
  c.sources.push(md('bad',join(tmp,'absent')));assert.throws(()=>rebuild(c,own));
  assert.equal(search(c,own,'x-y').total,2);
});
test('scopes and identity, global and wiki; drift never falls back to a similar file',t=>{
  const {c,tmp,root}=fixture(t),{c:d,tmp:tmp2}=fixture(t,'p2');
  const f=join(tmp,'x.md'),w=join(tmp,'wiki.md'),copy=join(tmp2,'x.md');
  for(const path of [f,w,copy]) writeFileSync(path,'same phrase');
  c.sources=[md('x',f),md('wiki',w,{area:'wiki'})];d.sources=[md('x',copy)];
  rebuild(c,own);rebuild(d,{project:'p2',viewer:'owner'});
  const id=find(c,bot,'same').id, wiki=find(c,own,'same',{scope:'wiki'}).id;
  assert.equal(search(c,own,'same',{scope:'all',others:[d]}).total,2);
  assert.equal(get(c,own,wiki).status,'DENIED');assert.equal(get(c,own,wiki,{scope:'wiki'}).text,'same phrase');
  for(const p of [null,{}, {project:'p'}, {viewer:'owner'}]) {
    assert.throws(()=>get(c,p,id));assert.throws(()=>search(c,p,'same'));assert.throws(()=>rebuild(c,p));
    assert.throws(()=>captureTerminal(c,p,()=>''));}
  assert.throws(()=>get(d,bot,id),/belongs to p2/);assert.throws(()=>search(c,bot,'same',{scope:'all',others:[d]}));
  assert.throws(()=>search(c,bot,'same',{scope:'wiki'}));assert.throws(()=>get(c,bot,wiki,{scope:'wiki'}));
  assert.throws(()=>search({...c,ledger:d.ledger},bot,'same'),/ledger belongs to p2/);
  assert.throws(()=>rebuild({...c,dir:d.dir},own),/store belongs to p2/);
  writeFileSync(f,'same phrase updated');assert.equal(get(c,bot,id).status,'CHANGED');
  assert.equal(search(c,bot,'same').total,0);rebuild(c,own);assert.equal(get(c,bot,id).status,'CHANGED');
  const id2=find(c,bot,'updated').id;unlinkSync(f);assert.equal(get(c,bot,id2).status,'MISSING');
  renameSync(root,root+'-old');mkdirSync(root);
  assert.throws(()=>search(c,own,'same'),/root binding changed/);assert.throws(()=>rebuild(c,own),/root binding changed/);
  assert.throws(()=>search({...c,roots:[pinRoot(root)]},own,'same'),/enrollment mismatch/);
});
test('Git commit and line address survive dirty worktree; binary attachment not text-indexed',t=>{
  const {c,tmp,root}=fixture(t,'p',({tmp,root})=>{execFileSync('git',['-C',root,'init','-q'],
    {env:{PATH:process.env.PATH,HOME:tmp,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'}});return [];});
  const env={PATH:process.env.PATH,HOME:tmp,GIT_CONFIG_NOSYSTEM:'1',
    GIT_CONFIG_GLOBAL:'/dev/null',GIT_AUTHOR_NAME:'Ada',GIT_AUTHOR_EMAIL:'a@example.invalid',
    GIT_COMMITTER_NAME:'Ada',GIT_COMMITTER_EMAIL:'a@example.invalid',GIT_AUTHOR_DATE:'2020-01-01T00:00:00Z',
    GIT_COMMITTER_DATE:'2020-01-01T00:00:00Z'};
  const git=(...a)=>execFileSync('git',['-C',root,...a],{env,encoding:'utf8',stdio:['ignore','pipe','pipe']});
  writeFileSync(join(root,'src.txt'),'header\n另行 line-token\n');
  git('add','--','src.txt');git('commit','-qm','synthetic-commit-message');const commit=git('rev-parse','HEAD').trim();
  const file=join(tmp,'sample.bin'),bytes=Buffer.from([0,1,255,65]);writeFileSync(file,bytes);
  c.sources=[opts('git','repo-git',{repo:root,commit,path:'src.txt',share:'project'}),
    md('attach',file,{area:'attachment',binary:true,author:'Lin',version:'v1'})];rebuild(c,own);
  writeFileSync(join(root,'src.txt'),'dirty tree only');
  const h=find(c,bot,'line-token');assert.equal(h.location.path,'src.txt');assert.equal(h.location.line,2);
  assert.equal(h.location.offset,7);assert.equal(h.author,'Ada');assert.equal(h.version,commit);
  assert.equal(get(c,bot,h.id).text,'另行 line-token');assert.equal(search(c,bot,'dirty tree').total,0);
  assert.match(get(c,bot,find(c,bot,'synthetic-commit-message').id).text,/synthetic-commit-message/);
  const bin=find(c,bot,'attach');assert.deepEqual(get(c,bot,bin.id).bytes,bytes);
  writeFileSync(file,'Authorization: Bearer binary-secret');assert.equal(get(c,bot,bin.id).status,'CHANGED');
  rebuild(c,own);const hidden=get(c,bot,find(c,bot,'attach').id);
  assert.ok(hidden.masked && !Object.hasOwn(hidden,'bytes'));assert.equal(search(c,bot,'binary-secret').total,0);
});
test('AC-13: ledger and linked file share the live blind-review gate; superseded receipt never unlocks',t=>{
  const {c,tmp}=fixture(t), put=(actor,kind,id,x)=>append(c.ledger,'p',actor,{id,kind,task:'t',...x});
  say(c,'seed','starting requirement');
  put('owner','rule','r',{prev:0,rev:1,void:[],ref:'seed',text:'approved'});
  const dispatch=(id,line,job,seat,gen,role)=>put('owner','dispatch',id,
    {rev:1,line,gen,job,seat,role,...(role==='review'?{target:'artifact'}:{})});
  dispatch('d1','devline','D','dev',1,'dev');
  put('dev','candidate','proposal',{rev:1,gen:1,job:'D',seat:'dev',cand:'artifact',ref:'d1',text:'build'});
  dispatch('a1','ra','A','a',1,'review');dispatch('b1','rb','B','b',1,'review');
  say(c,'private-a','private-finding','a'); const path=join(tmp,'review.md');writeFileSync(path,'peer-file');
  c.sources=[opts('ledger','events',{task:'t'}),md('review',path,{anchor:{task:'t',event:'private-a'}})];
  rebuild(c,own);const ids=['private-finding','peer-file'].map(q=>find(c,own,q).id);
  const verify=(visible)=>{
    for(const [i,q] of ['private-finding','peer-file'].entries()) {
      assert.equal(get(c,bot,ids[i]).status,visible?'OK':'DENIED');assert.equal(search(c,bot,q).total,Number(visible));
    }
  };
  verify(false);
  const deliver=(seat,job,gen,id)=>put(seat,'receipt',id,{rev:1,gen,job,seat,cand:'artifact',work:'DONE',text:'sent'});
  dispatch('c2','rb','C','c',2,'review');deliver('b','B',1,'old-b');verify(false);
  dispatch('b3','rb','B3','b',3,'review');verify(false);deliver('b','B3',3,'new-b');verify(true);
  put('owner','ungrant','deny-a',{ref:'private-a',grantee:'b'});verify(false);
  assert.equal(get(c,own,ids[1]).status,'OK');
});
test('content hashes check same-length drift and moved lines; no metadata-only shortcut',t=>{
  const {c,tmp,root}=fixture(t),s=join(tmp,'cc.jsonl');
  const row=t=>({cwd:root,type:'user',message:{role:'user',content:t}});
  jsonl(s,[row('alpha'),row('bravo')]);c.sources=[opts('claude','log',{file:s,share:'project'})];
  rebuild(c,own);const h=find(c,bot,'bravo');
  jsonl(s,[row('alpha'),row('delta')]);assert.equal(get(c,bot,h.id).status,'CHANGED');
  jsonl(s,[row('first'),row('alpha'),row('bravo')]);assert.equal(get(c,bot,h.id).status,'CHANGED');
  assert.equal(search(c,bot,'bravo').total,0);rebuild(c,own);
  assert.equal(find(c,bot,'bravo').location.line,3);assert.equal(get(c,bot,h.id).status,'CHANGED');
});
