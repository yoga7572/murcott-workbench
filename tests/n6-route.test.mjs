import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createUsageAdapter} from '../core/usage/index.mjs';

// This represents the host boundary, not an N3 server or a real session lookup.
test('offline route reads only the explicitly staged archive, using host-bound identity',()=>{
  const tmp = mkdtempSync(join(tmpdir(),'murcott-n6-'));
  try {
    const file = join(tmp,'clip.jsonl');
    writeFileSync(file,readFileSync(new URL('./n6-fixtures/claude.jsonl',import.meta.url)));
    const bundles = new Map([['P',{project:'P',owner:'u',dispatches:[{
      project:'P',task:'T',seat:'S',dispatch:'D',cli:'claude',cwd:'/work/T',startMs:0,endMs:100
    }],sources:[{project:'P',cli:'claude',session:'c-1',cwd:'/work/T',
      jsonl:readFileSync(file,'utf8'),marks:[{line:1,atMs:25}]}]}]]);
    const usage = createUsageAdapter(project=>bundles.get(project));
    const route = (trusted,request)=>usage({identity:trusted,path:request.path,
      query:request.query,body:request.body});
    const get = {path:'/usage',query:{},body:null,identity:{project:'P',actor:'u',role:'owner'}};
    assert.throws(()=>route(undefined,get),{code:'FORBIDDEN'});
    assert.throws(()=>route({project:'P',actor:'other',role:'seat'},get),{code:'FORBIDDEN'});
    const r = route({project:'P',actor:'u',role:'owner'},get);
    assert.equal(r.tasks[0].seats[0].runs[0].fields.output.value,2005);
    assert.deepEqual(r.rows.map(x=>[x.dispatch,x.line]),[['D',1]]);
  } finally { rmSync(tmp,{recursive:true,force:true}); }
});

function n3Example() {
  const project = 'p', identity = {project,actor:'owner',role:'owner'};
  const clip = readFileSync(new URL('./n6-fixtures/claude.jsonl',import.meta.url),'utf8').trim();
  const bundle = {project,owner:'owner',dispatches:[
    {project,task:'T',seat:'writer',dispatch:'dT',cli:'claude',cwd:'/same',startMs:10,endMs:20},
    {project,task:'OTHER-TASK',seat:'OTHER-SEAT',dispatch:'OTHER-DISPATCH',cli:'claude',cwd:'/same',
      startMs:15,endMs:30},
  ],sources:[
    {project,cli:'claude',session:'target-clip',cwd:'/same',jsonl:clip,marks:[{line:1,atMs:12}]},
    {project,cli:'claude',session:'shared-clip',cwd:'/same',jsonl:clip,marks:[{line:1,atMs:16}]},
    {project,cli:'claude',session:'OTHER-SESSION',cwd:'/same',jsonl:clip,marks:[{line:1,atMs:24}]},
    {project,cli:'claude',session:'UNASSIGNED-SESSION',cwd:'/off-task',
      jsonl:clip+'\n{"type":"unfamiliar"}',marks:[{line:1,atMs:40}]},
  ]};
  const loads = [];
  const usage = createUsageAdapter(p=>{
    loads.push(p);
    return p === project ? bundle : undefined;
  });
  // Replay the N3 adapter call shape in the handoff; not a socket or a clone of N3 auth.
  function get(entries=[],body=null,actor=identity) {
    const path = ['v1','usage'];
    const q = new Map(entries);
    const v = usage({identity:actor,path:[...path],query:Object.fromEntries(q),body});
    return {result:v};
  }
  return {get,identity,usage,bundle,loads};
}

test('N3 GET /v1/usage, bare or project assertion, exposes the owner project report',()=>{
  const {get,loads} = n3Example();
  const {result} = get();
  assert.deepEqual(get([['project','p']]),{result});
  assert.deepEqual(result.rows.map(r=>[r.task,r.usage.output]),[['T',2005],['OTHER-TASK',2005]]);
  assert.deepEqual(result.unassigned.map(r=>r.reason),['overlap','no-match']);
  assert.equal(result.skipped,1);
  assert.deepEqual(loads,['p','p']);
});

test('N3 task filter is a projection, never narrower attribution or an unassigned export',()=>{
  const {get} = n3Example();
  const query = [['project','p'],['task','T']];
  const {result} = get(query);
  assert.deepEqual(get([['task','T']]),{result});
  assert.deepEqual(result.rows.map(r=>[r.task,r.dispatch,r.usage.output]),[['T','dT',2005]]);
  assert.deepEqual(result.tasks.map(t=>t.task),['T']);
  const t = result.tasks[0];
  assert.equal(t.possiblyUnassigned,1);
  assert.deepEqual(t.fields.output,{value:null,observed:2005,missing:0});
  assert.deepEqual(result.unassigned,[]);
  assert.deepEqual(result.notices,[]);
  assert.deepEqual(result.counts,{});
  assert.equal(result.skipped,0);
  const published = JSON.stringify(result);
  for (const secret of ['OTHER-TASK','OTHER-SEAT','OTHER-DISPATCH','OTHER-SESSION',
    'UNASSIGNED-SESSION','shared-clip','/off-task','unknown-record'])
    assert.equal(published.includes(secret),false,secret);
  const {result:empty} = get([['project','p'],['task','not-in-project']]);
  assert.deepEqual(empty,{version:1,project:'p',rows:[],tasks:[],
    unassigned:[],notices:[],counts:{},skipped:0});
});

test('N3 path and query accept undefined body without altering the observed 2005 output',()=>{
  const {usage,identity,bundle} = n3Example();
  bundle.dispatches = bundle.dispatches.slice(0,1);
  bundle.sources = bundle.sources.slice(0,1);
  const q = {project:'p',task:'T'};
  for (const [query,body] of [[{},null],[q,null],[q,undefined]]) {
    const r = usage({identity,path:['v1','usage'],query,body});
    assert.equal(r.tasks[0].seats[0].runs[0].fields.output.value,2005);
  }
});

test('N3 query cannot nominate a project, actor or role, and the route still checks the owner',()=>{
  const {usage,identity,bundle,loads} = n3Example();
  const r = {identity,path:['v1','usage'],query:{project:'p',task:'T'},body:null};
  const denied = (changes,code)=>assert.throws(()=>usage({...r,...changes}),{code});
  denied({identity:undefined},'FORBIDDEN');
  denied({identity:{...identity,role:'seat'}},'FORBIDDEN');
  denied({query:{project:'foreign',task:'T'}},'FORBIDDEN');
  denied({query:{project:'p',task:'T',role:'owner'}},'BAD_REQUEST');
  for (const query of [[], {project:[]}, {task:[]}, {task:''}, {task:undefined},
    Object.create({task:'T'}), JSON.parse('{"__proto__":{"task":"T"}}')])
    denied({query},'BAD_REQUEST');
  denied({body:{identity}},'BAD_REQUEST');
  for (const path of ['/v1/usage',['v1'],['v1','usage','other']])
    denied({path},'NOT_FOUND');
  assert.deepEqual(loads,[]);
  denied({identity:{...identity,actor:'different-owner'}},'FORBIDDEN');
  denied({identity:{...identity,project:'other'} ,query:{}},'FORBIDDEN');
  assert.deepEqual(loads,['p','other']);
  bundle.dispatches[1].project = 'foreign';
  assert.throws(()=>usage(r),/invalid usage archive/);
});
