import test from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {openLinks} from '../core/project-links/index.mjs';

const sha=x=>createHash('sha256').update(x).digest('hex');
const seed=fileURLToPath(new URL('./n5-fixture/demo/',import.meta.url));
const change='changes/round.md', fact='environment/profiles.md';
const para='Browser profiles: amber is for docs.\nViolet is for offline demos.';
const own='alice', seat='dev', cmd={change,task:'T1',event:'r1',STATE:'accepted',NEXT:'ship',FAILED:'cleared'};
const get=p=>fs.readFileSync(p,'utf8'), put=(p,s)=>fs.writeFileSync(p,s);
function setup(t) {
  const base=fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'n5-')));
  t.after(()=>fs.rmSync(base,{recursive:true,force:true}));
  const projectRoot=join(base,'demo'), wikiRoot=join(base,'kb'), worktreeRoot=join(base,'wt');
  fs.cpSync(seed,projectRoot,{recursive:true});fs.mkdirSync(wikiRoot);fs.mkdirSync(worktreeRoot);
  for(const d of ['wiki','inbox']) fs.mkdirSync(join(wikiRoot,d));
  put(join(wikiRoot,'index.md'),'Index: first\n');put(join(wikiRoot,'wiki','a.md'),'Tier A\n');
  put(join(wikiRoot,'wiki','b.md'),'Tier B\n');put(join(worktreeRoot,'.gitignore'),'/.meta\n');
  const d={project:'demo',task:'T1',id:'r1',actor:own,kind:'rule',text:'use shared source'};
  const original={project:'demo',task:'T1',id:'z9',text:'literal\nline two\n'};
  const factPins=[{file:fact,line:3,sha256:sha(para)}];
  const options={projectRoot,wikiRoot,worktreeRoot,owner:own,seats:[seat],factPins,ledger:{
    current:(p,k,a)=>p===d.project && k===d.task && [own,seat].includes(a)?d:null,
    original:(p,k,id,a)=>p===original.project && k===original.task && id===original.id && a===own?original:null}};
  return {api:openLinks(options),options,projectRoot,wikiRoot,worktreeRoot,base,d,original,path:join(projectRoot,change)};
}
const yes=p=>({id:p.id,diffSha256:p.diffSha256,approve:true});

test('stored project: one shared source, relative refs, fences, unmapped and room origins',t=>{
  const {api}=setup(t), snap=api.scan(seat);
  assert.equal(snap.project,'demo');assert.deepEqual(snap,api.scan(own));
  const rd=snap.documents.find(x=>x.file==='README.md');
  assert.deepEqual(rd.repos,[{file:'README.md',line:4,repo:'ui',location:'../fictitious-ui'}]);
  assert(rd.lines.some(x=>x.includes('Unstructured')));
  const pr=snap.documents.find(x=>x.file.startsWith('prd/'));
  assert.deepEqual(pr.requirements.map(x=>[x.line,x.r,x.ac]),[[2,['R8','R15'],[]],[3,['R52','R53'],['AC-25']]]);
  const getTask=task=>api.taskDraft(seat,{origin:'change',file:change,task});
  assert.deepEqual(getTask('T1').ac,['AC-25']);assert.equal(getTask('T1').line,5);
  assert.equal(getTask('T2').mapping,'未对应需求');
  assert.deepEqual(api.taskDraft(seat,{origin:'room',task:'T3',requirements:'R15 AC-26'}).r,['R15']);
  assert.equal(api.taskDraft(seat,{origin:'room',task:'T4',requirements:''}).mapping,'未对应需求');
});

test('only explicit owner confirms exact preview; four edits, CRLF and final bytes',t=>{
  const {api,path}=setup(t);put(path,get(path).trimEnd().replaceAll('\n','\r\n'));
  const old=get(path), p=api.propose(own,cmd);
  assert.equal(get(path),old);assert.equal(p.baseSha256,sha(old));assert.equal(p.diffSha256,sha(p.diff));
  assert.match(p.diff,/^--- a\/changes\/round.md\n\+\+\+ b\/changes\/round.md\n@@ /);
  assert.match(p.diff,/\\ No newline at end of file/);
  p.diff='modified client copy';assert.notEqual(api.pending(own)[0].diff,p.diff);
  assert.throws(()=>api.confirm(seat,yes(p)));
  assert.throws(()=>api.confirm(own,{...yes(p),approve:false}));
  assert.throws(()=>api.confirm(own,{...yes(p),diffSha256:'0'.repeat(64)}));assert.equal(get(path),old);
  const r=api.confirm(own,yes(p));
  const expected=old.replace('| pending |','| ledger:demo/T1/r1 |').replace('STATE: open','STATE: accepted').replace('NEXT: inspect','NEXT: ship').replace('FAILED: none','FAILED: cleared');
  assert.equal(get(path),expected); assert.equal(r.sha256,sha(expected));
  assert.equal(api.pending(own).length,0);assert.throws(()=>api.confirm(own,yes(p)));
});

test('ledger drift, manual decision drift, missing and duplicate anchors: no silent winner',t=>{
  const {api,path,d}=setup(t), original=get(path);
  assert.equal(api.consistency(seat,'T1',change).status,'synced');
  const p=api.propose(own,cmd);d.text='owner changed decision';
  assert.throws(()=>api.confirm(own,yes(p)));assert.equal(get(path),original);d.text='use shared source';
  put(path,original.replace(d.text,'hand edit'));
  const c=api.consistency(seat,'T1',change);
  assert.equal(c.status,'正本未同步');assert.equal(c.actual[0].line,2);
  assert.equal(c.actual[0].text,'hand edit');assert.equal(c.expected.sha256,sha(d.text));
  assert.throws(()=>api.confirm(own,yes(p)));assert.match(get(path),/hand edit/);
  put(path,original.replace('demo/T1/r1','demo/T2/r1'));assert.equal(api.consistency(seat,'T1',change).reason,'missing');
  put(path,'DECISION ledger:demo/T1/r1: duplicate\n'+original);assert.equal(api.consistency(seat,'T1',change).reason,'ambiguous');
  assert.equal(api.discard(own,p.id),true);
});

test('isolation: symlink/identical replacement/changed parent, external content untouched',t=>{
  const {api,path,base,projectRoot}=setup(t), old=get(path), out=join(base,'outside.md');
  put(out,old);
  for(const f of ['../outside.md','changes/../README.md','/tmp/x.md','README.md'])
    assert.throws(()=>api.propose(own,{...cmd,change:f}));
  const p=api.propose(own,cmd);
  // Retain old inodes to rule out inode reuse in this fixture.
  fs.renameSync(path,path+'.prev');fs.symlinkSync(out,path);assert.throws(()=>api.confirm(own,yes(p)));
  fs.unlinkSync(path);put(path,old);assert.throws(()=>api.confirm(own,yes(p)));
  fs.unlinkSync(path);fs.renameSync(path+'.prev',path);
  const parent=join(projectRoot,'changes');fs.renameSync(parent,parent+'.prev');fs.mkdirSync(parent);
  fs.renameSync(join(parent+'.prev','round.md'),path);assert.throws(()=>api.confirm(own,yes(p)));
  assert.equal(get(out),old);assert.equal(get(path),old);
});

test('facts use pinned whole paragraphs; unseen text, changed text and recognizable secrets stay out',t=>{
  const {api,projectRoot,options}=setup(t), path=join(projectRoot,fact);
  const [hit]=api.facts(seat,'AMBER');assert.equal(hit.text,para);assert.equal(hit.line,3);assert.equal(hit.endLine,4);
  assert.deepEqual(api.facts(seat,'scratch'),[]);
  put(path,get(path).replace('amber','red'));assert.deepEqual(api.facts(seat,'red'),[]);
  const fake='password: synthetic-test-value';
  put(path,'# Header\n\n'+fake+'\n');options.factPins[0].sha256=sha(fake);
  assert.deepEqual(openLinks(options).facts(seat,'password'),[]);
  assert(!JSON.stringify(api.scan(seat)).includes('synthetic-test-value'));
});

test('wiki owner scope, no link following, two explicit collections, only inbox changes',t=>{
  const {api,wikiRoot,original}=setup(t), files=['index.md','wiki/a.md','wiki/b.md'];
  const before=files.map(f=>get(join(wikiRoot,f)));
  assert.deepEqual(api.wikiSearch(seat,''),[]); assert.throws(()=>api.selectWiki(seat,files));
  assert.throws(()=>api.selectWiki(own,['inbox/x.md']));api.selectWiki(own,['wiki/a.md']);
  assert.deepEqual(api.wikiSearch(seat,'Tier').map(x=>x.file),['wiki/a.md']);
  const c={task:'T1',event:'z9',approve:true};
  assert.throws(()=>api.collect(seat,c));assert.throws(()=>api.collect(own,{...c,approve:false}));
  assert.throws(()=>api.collect(own,{...c,event:'not-found'}));
  const a=api.collect(own,c), b=api.collect(own,c);assert.notEqual(a.file,b.file);
  assert.deepEqual(fs.readdirSync(join(wikiRoot,'inbox')).sort(),[a,b].map(x=>x.file.slice(6)).sort());
  for(const f of [a,b]) assert.equal(get(join(wikiRoot,f.file)),'Source: ledger:demo/T1/z9\nSHA-256: '+sha(original.text)+'\n\n'+original.text);
  assert.deepEqual(files.map(f=>get(join(wikiRoot,f))),before);
});

test('all public operations fail closed without a bound identity; worktree link never replaces',t=>{
  const {api,worktreeRoot,projectRoot}=setup(t);
  for(const key of Object.keys(api)) for(const who of [undefined,'','unbound']) assert.throws(()=>api[key](who),key);
  assert.throws(()=>api.attachWorktree(seat));assert.equal(api.attachWorktree(own).created,true);
  assert.equal(fs.realpathSync(join(worktreeRoot,'.meta')),projectRoot);assert.equal(api.attachWorktree(own).created,false);
  fs.unlinkSync(join(worktreeRoot,'.meta'));put(join(worktreeRoot,'.meta'),'mine');
  assert.throws(()=>api.attachWorktree(own));assert.equal(get(join(worktreeRoot,'.meta')),'mine');
});

test('directory observation sees an added file after open and rechecks without mutating it',async t=>{
  const {api,projectRoot}=setup(t), file='prd/added.md'; let stop;
  try {
    await new Promise((resolve,reject)=>{
      const timeout=setTimeout(()=>reject(Error('watch timeout')),3500);
      stop=api.watch(seat,e=>{
        if(e.ok && e.snapshot.documents.some(x=>x.file===file)){clearTimeout(timeout);resolve();}
      },30);
      put(join(projectRoot,file),'R99 new\n');
    });
  } finally {stop?.();}
  assert.equal(get(join(projectRoot,file)),'R99 new\n');
});

test('unrecognized tables or footers cannot write; judge accepted, preview cannot inject lines',t=>{
  const {api,path,d}=setup(t), old=get(path);
  d.kind='receipt';assert.throws(()=>api.propose(own,cmd));d.kind='judge';
  const p=api.propose(own,cmd);assert(api.discard(own,p.id));
  for(const value of ['ok\nSTATE: fake','x|extra cell',' ']) assert.throws(()=>api.propose(own,{...cmd,STATE:value}));
  for(const changed of [old.replace('| Evidence |','| Other |'),old.replace('NEXT:','NEXT?'),
    old.replace('| T2 |','| T1 |'),old+'postscript\n']){
    put(path,changed);assert.throws(()=>api.propose(own,cmd));assert.equal(get(path),changed);
    assert.deepEqual(api.scan(seat).documents.find(x=>x.file===change).lines,changed.split('\n'));
  }
});

test('wiki symlink, hard link, redirected inbox, replaced root and missing ignore fail closed',t=>{
  const {api,wikiRoot,base,worktreeRoot}=setup(t), outside=join(base,'outside');
  fs.mkdirSync(outside);const f=join(outside,'other.md');put(f,'unrelated');
  for(const kind of ['soft','hard']) {
    const p=join(wikiRoot,'wiki',kind+'.md');
    if(kind==='soft') fs.symlinkSync(f,p);else fs.linkSync(f,p);
    assert.throws(()=>api.selectWiki(own,['wiki/'+kind+'.md']));
  }
  fs.renameSync(join(wikiRoot,'inbox'),join(wikiRoot,'held'));fs.symlinkSync(outside,join(wikiRoot,'inbox'));
  const c={task:'T1',event:'z9',approve:true};assert.throws(()=>api.collect(own,c));
  assert.deepEqual(fs.readdirSync(outside),['other.md']);
  fs.renameSync(wikiRoot,wikiRoot+'.saved');fs.mkdirSync(wikiRoot);fs.mkdirSync(join(wikiRoot,'inbox'));
  assert.throws(()=>api.collect(own,c));assert.deepEqual(fs.readdirSync(join(wikiRoot,'inbox')),[]);
  put(join(worktreeRoot,'.gitignore'),'/.meta\n!/.meta\n');assert.throws(()=>api.attachWorktree(own));
  assert(!fs.existsSync(join(worktreeRoot,'.meta')));
});
