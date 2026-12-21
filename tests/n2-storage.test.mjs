import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createPrivateKey, createPublicKey, sign } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { init,append,show,event,ledgerFor,FORMAT } from '../core/ledger.mjs';
import { verifyDevice,signingDigest } from '../core/ledger-auth.mjs';
import { room } from '../core/room.mjs';

const P='repo',O='product',T='one';
const make=(id,kind,fields={})=>({id,kind,task:T,...fields});
const E=(command,actor=O)=>({actor,command});
const root=make('q','say',{scope:'main',text:'source'});
const rule=make('r','rule',{prev:0,rev:1,void:[],ref:'q',text:'verify'});
// Fixed PUBLIC test material, constructed in RAM only. Never use these
// deterministic keys for anything except this isolated fixture.
function fixtureKey(byte) {
  const der=Buffer.concat([Buffer.from('302e020100300506032b657004220420','hex'),Buffer.alloc(32,byte)]);
  const key=createPrivateKey({key:der,format:'der',type:'pkcs8'});
  return {key,x:createPublicKey(key).export({format:'jwk'}).x};
}
const k1=fixtureKey(17),k2=fixtureKey(34);
function signed(cmd,device,k,project=P,actor=O) {
  const value=sign(null,signingDigest(project,O,actor,cmd,device),k.key).toString('base64url');
  return {...cmd,sig:{device,value}};
}
const first=signed(make('enroll','device',{op:'add',deviceId:'d1',publicKey:k1.x}),'d1',k1);
const add=signed(make('next','device',{op:'add',deviceId:'d2',publicKey:k2.x}),'d1',k1);
const remove=signed(make('remove','device',{op:'remove',deviceId:'d1'}),'d2',k2);
const api=ledgerFor(P,verifyDevice);
function disk(t) {
  const base=mkdtempSync(join(tmpdir(),'n2-ledger-')); t.after(()=>rmSync(base,{recursive:true,force:true}));
  const dir=join(base,'db'); init(dir,P,O);
  return {dir, put:(c,who=O)=>append(dir,P,who,c), read:(who=O)=>show(dir,P,T,who)};
}

test('bootstrap proof-of-possession + owner binding; rotation checks pre-event registry across tasks',()=>{
  const view=xs=>api.project(O,xs,T,O);
  assert.throws(()=>view([E({...first,sig:null})]),/signature/);
  assert.throws(()=>view([E(first,'seat')]),/owner/);
  assert.throws(()=>view([E(signed({...first,publicKey:k2.x},'d1',k1))]),/signature/);
  const a=[E(first),E(root),E(signed(rule,'d1',k1))];
  assert.equal(view(a).history.at(-1).unsigned,false);
  assert.throws(()=>view([...a,E(signed({...add,id:'self-add'},'d2',k2))]),/signer/);
  assert.throws(()=>view([...a,E(signed(make('last','device',{op:'remove',deviceId:'d1'}),'d1',k1))]),/final/);
  assert.throws(()=>view([...a,E(signed({...add,id:'replace',deviceId:'d1'},'d1',k1))]),/already used/);
  const rotated=[...a,E(add),E(remove)];
  const use=make('other-rule','rule',{...rule,id:'r2',task:'two',ref:'other'});
  const multi=[...rotated,E({...root,id:'other',task:'two'})];
  assert.throws(()=>view([...multi,E(signed(use,'d1',k1))]),/inactive/);
  assert.throws(()=>view([...multi,E(use)]),/signature/);
  assert.throws(()=>view([...multi,E(signed({...add,id:'old-name',deviceId:'d1'},'d2',k2))]),/already used/);
  const ok=[...multi,E(signed(use,'d2',k2))];
  assert.deepEqual(api.project(O,ok,'two',O).n2.devices,
    [{deviceId:'d1',active:false},{deviceId:'d2',active:true}]);
  assert.equal(view(ok).history.find(e=>e.command.id==='r').unsigned,false);
});

test('signed content binds domain/project/task/actor/device/id and canonical field order',()=>{
  const wire='["herder.ledger.action",5,"repo","product","product","d1",[["id","r"],["kind","rule"],["prev",0],["ref","q"],["rev",1],["task","one"],["text","verify"],["void",[]]]]';
  assert.deepEqual(signingDigest(P,O,O,rule,'d1'),createHash('sha256').update(wire).digest());
  const s=signed(rule,'d1',k1);
  const verify=cmd=>api.project(O,[E(first),E(root),E(cmd)],T,O);
  const reordered=Object.fromEntries(Object.entries(s).reverse());
  assert.equal(verify({...reordered,sig:{value:s.sig.value,device:'d1'}}).revision,1);
  for(const c of [{...s,text:'different'},{...s,id:'different'},signed(rule,'d1',k1,'other'),
    signed(rule,'d1',k1,P,'seat'),signed(rule,'d1',k2),{...s,sig:{...s.sig,device:'d2'}}])
    assert.throws(()=>verify(c),/signature|signer/);
  assert.throws(()=>api.project(O,[E(first),E({...root,task:'two'}),E({...s,task:'two'})],'two',O),/signature/);
  assert.throws(()=>ledgerFor('other',verifyDevice).project(O,[E(first)],T,O),/signature/);
  assert.throws(()=>ledgerFor(P,()=>Promise.resolve(true)).project(O,[E(first)],T,O),/signature/);
  assert.throws(()=>verify({...s,sig:{...s.sig,value:s.sig.value+'='}}),/signature/);
  assert.equal(verifyDevice(k1.x,signingDigest(P,O,O,s,'d1'),s.sig.value),true);
});

test('all tier-3 paths require owner and current-key proof; ordinary dispatch/flag need no proof',()=>{
  const view=xs=>api.project(O,xs,T,O);
  const tuple={rev:1,gen:1,job:'work',seat:'dev'};
  const dispatch=make('send','dispatch',{...tuple,line:'build',role:'dev'});
  const stem=[E(first),E(root),E(signed(rule,'d1',k1)),E(dispatch),
    E(make('c','candidate',{...tuple,ref:'send',cand:'v',text:'delivery'}),'dev'),
    E(make('done','receipt',{...tuple,cand:'v',work:'DONE',text:'done'}),'dev')];
  const grant=make('g','grant',{ref:'q',grantee:'reader'});
  const mandate=make('m','mandate',{ref:'q',actions:['run-check'],lines:['build'],seats:['dev'],
    maxSeconds:30,maxRounds:2,maxUnits:100,stop:'on failure',trigger:'receipt',expiresAt:1893456000000});
  const fixed=[...stem,E(signed(grant,'d1',k1)),E(signed(mandate,'d1',k1))];
  for(const c of [make('r2','rule',{...rule,id:'r2',prev:1,rev:2}),
    make('j','judge',{...tuple,cand:'v',receipt:'done',ref:'done',verdict:'PASS',text:'passed'}),
    {...dispatch,id:'reuse',gen:2,job:'work2',reuse:'v'}, {...grant,id:'g2',grantee:'reader2'},
    make('un','ungrant',{ref:'q',grantee:'reader'}),{...mandate,id:'m2'},make('rev','revoke',{ref:'m'}),add]) {
    assert.throws(()=>view([...fixed,E({...c,sig:null})]),/signature/);
    assert.throws(()=>view([...fixed,E(signed(c,'d1',k1),'dev')]),/owner/);
    assert.equal(view([...fixed,E(signed(c,'d1',k1))]).history.at(-1).unsigned,false);
  }
  assert.equal(view([...fixed,E(make('f','flag',{ref:'q',status:'open'}))]).history.at(-1).unsigned,null);
});

test('disk and pure replay agree, duplicate after rotation is a no-op, bad stored proof fails every open',t=>{
  const {dir,put,read}=disk(t);
  const sr=signed(rule,'d1',k1), log=[root,first,sr,add,remove];
  log.forEach(c=>put(c));
  assert.deepEqual(read(),api.project(O,log.map(c=>E(c)),T,O));
  assert.equal(put({...sr,sig:{value:sr.sig.value,device:'d1'}}).inserted,false);
  assert.throws(()=>put({...sr,text:'changed'}),/conflict/);
  assert.equal(read().history.length,5);
  const db=new DatabaseSync(join(dir,'ledger.sqlite'));
  db.prepare('UPDATE events SET body=? WHERE id=?').run(JSON.stringify({...sr,text:'tampered'}),'r');
  db.close();
  assert.throws(()=>read(),/signature/);
  assert.throws(()=>event(dir,P,T,'q',O),/signature/);
  assert.throws(()=>put(make('x','say',{scope:'main',text:'hi'})),/signature/);
});

test('injected verifier is shared by write, disk replay, reads and projection; strict boolean result',t=>{
  const {dir}=disk(t);
  const calls=[];
  const injected=ledgerFor(P,(...args)=>{calls.push(args[0]);return verifyDevice(...args)});
  injected.append(dir,O,first); assert.deepEqual(calls,[k1.x]);
  calls.length=0; injected.append(dir,O,root); assert.deepEqual(calls,[k1.x]);
  calls.length=0; injected.show(dir,T,O); assert.deepEqual(calls,[k1.x]);
  calls.length=0; injected.event(dir,T,'q',O); assert.deepEqual(calls,[k1.x]);
  calls.length=0; injected.project(O,[E(first)],T,O); assert.deepEqual(calls,[k1.x]);
  assert.throws(()=>ledgerFor(P,()=>1).show(dir,T,O),/signature/);
});

test('original retrieval, fresh room search, and summary reflect revocation and explicit regrant',t=>{
  const {dir,put}=disk(t); put(root);
  const note=make('src','comment',{ref:'q',repo:'repo',commit:'f'.repeat(40),path:'f',lineNo:1,text:'needle'});
  put(note,'peer');
  assert.equal(room('get',dir,P,T,'src','reader').text,'needle');
  put(make('deny','ungrant',{ref:'src',grantee:'reader'}));
  assert.throws(()=>room('get',dir,P,T,'src','reader'),/not visible/);
  const denied=room('view',dir,P,T,'needle','reader');
  assert.equal(denied.total,0); assert.deepEqual(denied.brief.n2.comments,[]);
  assert.equal(room('get',dir,P,T,'src',O).text,'needle');
  put(make('allow','grant',{ref:'src',grantee:'reader'}));
  assert.equal(room('view',dir,P,T,'needle','reader').total,1);
});

test('scoped seat entry rejects another job, actor, project, line or terminal state and audits denials',t=>{
  const {dir,put}=disk(t); put(root); put(rule);
  const jw={rev:1,gen:1,job:'jobA',seat:'dev'};
  put(make('da','dispatch',{...jw,line:'build',role:'dev'}));
  put(make('db','dispatch',{...jw,job:'jobB',line:'parallel',role:'dev'}));
  const b={project:P,task:T,line:'build',job:'jobA',seat:'dev'};
  const c=make('cand','candidate',{...jw,cand:'x',ref:'da',text:'ok'});
  for(const [actor,binding,cmd] of [['dev',b,{...c,job:'jobB'}],['peer',b,c],['dev',{...b,project:'else'},c],
    ['dev',{...b,line:'parallel'},c],['dev',b,{...c,task:'else'}],['dev',b,{...c,kind:'rule'}]])
    assert.throws(()=>api.appendAssigned(dir,actor,binding,cmd),/scope/);
  const before=api.anomalies(dir,T,O); assert.equal(before.length,6);
  assert.ok(before.every(a=>a.code==='ASSIGNMENT_SCOPE' && !('body' in a)));
  assert.throws(()=>api.anomalies(dir,T,'dev'),/owner/);
  assert.equal(api.appendAssigned(dir,'dev',b,c).inserted,true);
  const done=make('done','receipt',{...jw,cand:'x',work:'DONE',text:'ready'});
  api.appendAssigned(dir,'dev',b,done);
  assert.equal(api.appendAssigned(dir,'dev',b,done).inserted,false);
  assert.deepEqual(api.event(dir,T,'done',O).assignment,b);
  assert.throws(()=>api.appendAssigned(dir,'dev',b,{...done,id:'again'}),/scope/);
  const newer=make('d2','dispatch',{...jw,gen:2,job:'job2',line:'build',role:'dev'}); put(newer);
  assert.throws(()=>api.appendAssigned(dir,'dev',b,{...c,id:'late'}),/scope/);
  put(make('r2','rule',{prev:1,rev:2,void:['job2'],ref:'q',text:'stop'}));
  assert.throws(()=>api.appendAssigned(dir,'dev',{...b,job:'job2'},{...c,id:'void',gen:2,job:'job2'}),/scope/);
  assert.equal(api.anomalies(dir,T,O).length,9);
});

test('format 2 refused without implicit migration',t=>{
  const {dir,read}=disk(t);
  assert.equal(FORMAT,4);
  const db=new DatabaseSync(join(dir,'ledger.sqlite')); db.exec('PRAGMA user_version=2'); db.close();
  assert.throws(read,/format version 2/);
});

test('each mandate field is signature-bound on append and SQLite replay',t=>{
  const {dir,put,read}=disk(t);
  const mandate=make('m','mandate',{ref:'q',actions:['dispatch-review'],lines:['review'],seats:['reviewer'],
    maxSeconds:3600,maxRounds:3,maxUnits:1000,stop:'on refusal',trigger:'candidate',expiresAt:1893456000000});
  const sm=signed(mandate,'d1',k1);
  const edits=[{trigger:'receipt'},{expiresAt:1893456000001}];
  put(root); put(first);
  for(const edit of edits) {
    const changed={...sm,...edit};
    assert.notDeepEqual(signingDigest(P,O,O,sm,'d1'),signingDigest(P,O,O,changed,'d1'));
    assert.throws(()=>put(changed),/invalid device signature/);
    assert.throws(()=>api.project(O,[E(root),E(first),E(changed)],T,O),/invalid device signature/);
  }
  assert.deepEqual(read().n2.mandates,[]);
  assert.equal(put(sm).inserted,true);
  assert.equal(put(sm).inserted,false);
  const expected=api.project(O,[E(root),E(first),E(sm)],T,O);
  assert.deepEqual(read(),expected);
  assert.deepEqual(event(dir,P,T,'m',O).command,sm);
  const {trigger,expiresAt,unsigned}=expected.n2.mandates[0];
  assert.deepEqual([trigger,expiresAt,unsigned],['candidate',1893456000000,false]);
  const db=new DatabaseSync(join(dir,'ledger.sqlite'));
  try {
    const query=db.prepare('SELECT body FROM events WHERE id=?');
    const update=db.prepare('UPDATE events SET body=? WHERE id=?');
    const original=query.get('m').body;
    assert.deepEqual(JSON.parse(original),sm);
    for(const edit of edits) {
      update.run(JSON.stringify({...sm,...edit}),'m');
      assert.throws(read,/invalid device signature/);
      assert.throws(()=>event(dir,P,T,'m',O),/invalid device signature/);
      assert.throws(()=>put(make('try','say',{scope:'main',text:'not appended'})),/invalid device signature/);
      update.run(original,'m');
    }
  } finally { db.close(); }
  assert.deepEqual(read(),expected);
});

test('unreleased format-3 mandates are rejected without synthesizing fields or rewriting the store',t=>{
  const {dir,put,read}=disk(t);
  put(root);
  const legacy=JSON.stringify(make('m','mandate',{ref:'q',actions:['dispatch-review'],lines:['review'],
    seats:['reviewer'],maxSeconds:30,maxRounds:1,maxUnits:100,stop:'on failure',sig:null}));
  const path=join(dir,'ledger.sqlite');
  const db=new DatabaseSync(path);
  try {
    db.exec('BEGIN; PRAGMA user_version=3; UPDATE meta SET format=3;');
    db.prepare('INSERT INTO events(id,actor,body) VALUES(?,?,?)').run('m',O,legacy);
    db.exec('COMMIT;');
  } finally { db.close(); }
  assert.throws(read,/unsupported ledger format version 3.*no migration/);
  assert.throws(()=>put(make('try','say',{scope:'main',text:'not appended'})),/unsupported ledger format version 3/);
  const untouched=new DatabaseSync(path,{readOnly:true});
  try {
    assert.equal(untouched.prepare('PRAGMA user_version').get().user_version,3);
    assert.equal(untouched.prepare('SELECT format FROM meta').get().format,3);
    assert.equal(untouched.prepare('SELECT body FROM events WHERE id=?').get('m').body,legacy);
    assert.equal(untouched.prepare('SELECT COUNT(*) AS n FROM events').get().n,2);
  } finally { untouched.close(); }
});
