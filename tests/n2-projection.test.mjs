import test from 'node:test';
import assert from 'node:assert/strict';
import { ledgerFor, project, append, show, event } from '../core/ledger.mjs';
import { brief, search } from '../core/room.mjs';

const O='owner', P='sample-project', T='alpha';
const q={id:'q',task:T,kind:'say',scope:'main',text:'public root'};
const rule={id:'r',task:T,kind:'rule',prev:0,rev:1,void:[],ref:'q',text:'review this'};
const tuple={rev:1,gen:1,job:'j',seat:'dev'};
const d={id:'send',kind:'dispatch',task:T,...tuple,line:'build',role:'dev'};
const delivered={id:'c',kind:'candidate',task:T,...tuple,cand:'cand',ref:'send',text:'new candidate'};
const receipt={id:'ret',kind:'receipt',task:T,...tuple,cand:'cand',work:'DONE',text:'ready'};
const decision={id:'pass',task:T,kind:'judge',...tuple,cand:'cand',receipt:'ret',ref:'c',verdict:'PASS',text:'ok'};
const comment={id:'cmt',task:T,kind:'comment',ref:'c',repo:'core',commit:'a'.repeat(40),
  path:'src/路径.mjs',lineNo:7,text:'mark here'};
const mandate={id:'auto',task:T,kind:'mandate',ref:'c',actions:['advance-task','run-check'],
  lines:['build'],seats:['dev'],maxSeconds:60,maxRounds:3,maxUnits:500,stop:'first failed verification',
  trigger:'candidate',expiresAt:1893456000000};
const E=(command,actor=O)=>({actor,command});
const prefix=[E(q),E(rule),E(d),E(delivered,'dev')];
const stub=()=>true; // Pure reducer tests only; real signatures in n2-storage.
const bound=ledgerFor(P,stub);
const view=(ev,v=O)=>bound.project(O,ev,T,v);
const hit=(s,id)=>s.history.find(e=>e.command.id===id);
const mk=(id,kind,ref,more={})=>({id,kind,task:T,ref,...more});

test('comment pins full repository coordinates, validates shape, and keeps attribution',()=>{
  const s=view([...prefix,E({...comment,...tuple},'dev')]);
  assert.deepEqual(s.n2.comments,['cmt']);
  assert.deepEqual([hit(s,'cmt').cand,hit(s,'cmt').line,hit(s,'cmt').job],['cand','build','j']);
  for(const more of [{path:'../a'},{path:'/a'},{path:'A:/tmp'},{path:'a\\b'},{lineNo:0},
    {commit:'123'},{job:'j'},{actor:O},{unsigned:true},{sig:null}])
    assert.throws(()=>view([...prefix,E({...comment,...more},'dev')]));
  assert.throws(()=>view([...prefix,E({...comment,...tuple},'other')]),/seat/);
  assert.throws(()=>view([...prefix,E(receipt,'dev'),E({...comment,...tuple},'dev')]),/inactive/);
  assert.throws(()=>view([...prefix,E({...comment,task:'other'})]),/cross-task/);
});

test('unsigned tier-3 decisions are marked on history and room rows; seat and field spoofing fail',()=>{
  const trail=[...prefix,E(receipt,'dev'),E(decision)];
  const s=view(trail);
  for(const id of ['r','pass']) {
    assert.equal(hit(s,id).unsigned,true); assert.equal(hit(s,id).command.sig,null);
    assert.match(search(s,O,id).messages.find(m=>m.id===id).label,/未经确认装置签署/);
  }
  assert.equal(hit(s,'send').unsigned,null);
  const reuse={...d,id:'reuse',gen:2,job:'j2',reuse:'cand'};
  assert.equal(hit(view([...trail,E(reuse)]),'reuse').unsigned,true);
  for(const c of [rule,decision,reuse,mandate,mk('acl','grant','c',{grantee:'dev'})])
    assert.throws(()=>view([...trail,E({...c,id:'bad'},'dev')]),/owner/);
  assert.throws(()=>view([...prefix,E({...decision,unsigned:false})]),/fields/);
  assert.throws(()=>view([...prefix,E({...mandate,sig:{device:'ghost',value:'A'.repeat(86)}})]),/no registered/);
});

test('mandate and revoke project scoped authority, budgets and stops without scheduling work',()=>{
  const log=[...prefix,E(mandate)];
  const a=view(log).n2.mandates[0];
  assert.deepEqual(a,{id:'auto',ref:'c',actions:['advance-task','run-check'],lines:['build'],seats:['dev'],
    maxSeconds:60,maxRounds:3,maxUnits:500,stop:mandate.stop,trigger:'candidate',expiresAt:1893456000000,
    active:true,unsigned:true});
  const revoked=[...log,E(mk('stop','revoke','auto'))];
  assert.equal(view(revoked).n2.mandates[0].active,false);
  assert.deepEqual(view(revoked,'dev').n2.mandates,[]);
  assert.throws(()=>view([...revoked,E(mk('again','revoke','auto'))]),/active/);
  assert.throws(()=>view([...log,E(mk('foreign','revoke','auto',{task:'other'}))]),/cross-task/);
  for(const more of [{actions:['judge']},{actions:['external']},{maxSeconds:0},{seats:[]},
    {maxRounds:-1},{maxUnits:1.5},{stop:' '},{lines:['x','x']}])
    assert.throws(()=>view([...prefix,E({...mandate,...more})]));
});

test('mandate requires both wire fields and projects them without consulting wall-clock time',()=>{
  const {trigger,expiresAt,...legacy}=mandate;
  for(const c of [legacy,{...legacy,trigger},{...legacy,expiresAt}])
    assert.throws(()=>view([...prefix,E(c)]),/fields/);
  for(const bad of ['','manual','judge','dispatch','Candidate',null,['candidate']])
    assert.throws(()=>view([...prefix,E({...mandate,trigger:bad})]),/trigger/);
  for(const bad of [0,-1,1.5,Infinity,NaN,'1893456000000',null,8_640_000_000_000_001])
    assert.throws(()=>view([...prefix,E({...mandate,expiresAt:bad})]),/expiresAt/);
  const projectMandate=c=>view([...prefix,E(c)]).n2.mandates[0];
  const baseline=projectMandate(mandate);
  assert.deepEqual(projectMandate({...mandate,trigger:'receipt'}),{...baseline,trigger:'receipt'});
  assert.deepEqual(projectMandate({...mandate,expiresAt:1}),{...baseline,expiresAt:1});
  const past=[...prefix,E({...mandate,expiresAt:1})];
  assert.equal(view(past).n2.mandates[0].active,true);
  assert.equal(view([...past,E(mk('revoke-expired','revoke','auto'))]).n2.mandates[0].active,false);
});

test('flags are owner-only open/done transitions and can be reopened',()=>{
  const log=[...prefix,E(mk('f','flag','c',{status:'open'}))];
  assert.deepEqual(view(log).n2.flags,[{ref:'c',status:'open',event:'f'}]);
  assert.throws(()=>view([...log,E(mk('twice','flag','c',{status:'open'}))]),/transition/);
  const done=[...log,E(mk('fd','flag','c',{status:'done'}))];
  assert.equal(view(done).n2.flags[0].status,'done');
  assert.equal(view([...done,E(mk('fo','flag','c',{status:'open'}))]).n2.flags[0].status,'open');
  assert.deepEqual(view(log,'dev').n2.flags,[]);
  assert.throws(()=>view([...prefix,E(mk('x','flag','c',{status:'open'}),'dev')]),/owner/);
});

test('ACL denial taints transitive quotes, coexists with blind review, grants never override it',()=>{
  const review=(id,seat)=>({...d,id,gen:1,job:id+'job',line:id,role:'review',seat,target:'cand'});
  const hist=[...prefix,E(review('auditA','A')),E(review('auditB','B')),E({...comment,text:'needle-only'},'A'),
    E(mk('quote','reply','cmt',{text:'echo-only'}),'reader')];
  const acl=(id,kind)=>E(mk(id,kind,'cmt',{grantee:'B'}));
  const allowed=[...hist,acl('open','grant')];
  assert.ok(!hit(view(allowed,'B'),'cmt')); assert.equal(search(view(allowed,'B'),'B','needle-only').total,0);
  const submitted=[...allowed,E({...receipt,id:'rb',job:'auditBjob',seat:'B'},'B')];
  assert.ok(hit(view(submitted,'B'),'cmt'));
  const denied=[...submitted,acl('deny','ungrant')], hidden=view(denied,'B');
  assert.ok(!hit(hidden,'cmt') && !hit(hidden,'quote'));
  assert.deepEqual(hidden.n2.comments,[]); assert.equal(search(hidden,'B','echo-only').total,0);
  assert.ok(!JSON.stringify(brief(hidden,'B')).includes('needle-only'));
  assert.ok(hit(view(denied),'cmt'));
  const restored=view([...denied,acl('again','grant')],'B');
  assert.ok(hit(restored,'cmt') && hit(restored,'quote'));
  assert.deepEqual(view(denied).n2.access,[{ref:'cmt',grantee:'B',allow:false,event:'deny'}]);
  assert.throws(()=>view([...hist,E(mk('deny','ungrant','cmt',{grantee:O}))]),/non-owner/);
});

test('search masks credential-like fragments, retains pointer, never searches raw secret',()=>{
  const secrets=['sk-proj-1234567890ABCDEFG','ghp_0123456789ABCDEF','plain-secret-value'];
  const c={...comment,text:'hint '+secrets[0]+' '+secrets[1]+' token='+secrets[2]};
  const s=view([...prefix,E(c)]);
  for(const term of secrets) assert.equal(search(s,O,term).total,0);
  const r=search(s,O,'hint').messages[0];
  assert.equal(r.id,c.id); assert.equal(r.indexMasked,true); assert.match(r.text,/redacted/);
  for(const term of secrets) assert.ok(!JSON.stringify(r).includes(term));
  assert.equal(hit(s,c.id).command.text,c.text);
  assert.throws(()=>view([...prefix,E({...c,id:secrets[1]})]),/non-secret pointer/);
});

test('old read/write signatures are not verifier option bags; empty identities fail closed',()=>{
  assert.throws(()=>project(O,prefix,T,O,stub),/exactly/);
  assert.throws(()=>project(O,[...prefix,E(comment)],T,O),/bound project/);
  assert.throws(()=>append('',P,O,q,stub),/exactly/);
  assert.throws(()=>show('',P,T,O,stub),/exactly/);
  assert.throws(()=>event('',P,T,'q',O,stub),/exactly/);
  assert.throws(()=>ledgerFor(P),/exactly/);
  assert.throws(()=>ledgerFor('',stub),/project/);
  for(const args of [[O,prefix,T],[O,prefix,T,''],[O,prefix,T,O,stub]])
    assert.throws(()=>bound.project(...args));
  assert.throws(()=>view([...prefix,E(comment,'')]),/actor/);
  assert.throws(()=>bound.anomalies('','t'),/exactly/);
});
