import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createUsageAdapter} from '../core/usage/index.mjs';

const fixture = cli => readFileSync(new URL('./n6-fixtures/'+cli+'.jsonl',import.meta.url),'utf8');
const project = 'orchard', identity = {project,actor:'gardener',role:'owner'};
const request = {identity,path:'/usage',query:{},body:null};
const cwd = '/synthetic/tree';
const run = (dispatch,cli,opts={}) => ({project,task:'fruit',seat:dispatch,dispatch,cli,
  cwd,startMs:10,endMs:20,...opts});
const src = (cli,jsonl,marks=[],opts={}) => ({project,cli,session:'session-'+cli,cwd,jsonl,marks,...opts});
const make = (dispatches,sources) => ({project,owner:'gardener',dispatches,sources});
const adapter = b => createUsageAdapter(p=>p === b.project ? b : null);
const report = (ds,ss) => adapter(make(ds,ss))(request);
const cod = (last,total) => JSON.stringify({type:'event_msg',payload:{type:'token_count',
  info:{last_token_usage:last,total_token_usage:total}}});
const use = (i,o,c=undefined) => ({input_tokens:i,output_tokens:o,total_tokens:i+o,cached_input_tokens:c});
const mark = (atMs,i) => ({line:i+1,atMs});
const cc = (lines,times) => src('codex',lines.join('\n'),times.map(mark));
const assistant = (usage,extra={}) => JSON.stringify({type:'assistant',message:{usage,...extra}});

test('AC-24: original redacted bytes; two CLI seats and one external on one task',()=>{
  const b = report([run('A','codex'),run('B','claude'),run('X','external')],[
    src('codex',fixture('codex'),[mark(11,0)]),
    src('claude',fixture('claude'),[mark(12,0)])
  ]);
  assert.equal(b.version,1);
  assert.deepEqual(b.rows.map(r=>[r.task,r.seat,r.dispatch,r.usage]),[
    ['fruit','A','A',{input:21218,output:251,cacheRead:9472,cacheWrite:null,reasoningOutput:0,total:21469}],
    ['fruit','B','B',{input:2,output:2005,cacheRead:112669,cacheWrite:33975,reasoningOutput:null,total:null}]
  ]);
  const t = b.tasks[0], [a,c,x] = t.seats;
  assert.equal(a.runs[0].fields.input.value,21218);
  assert.equal(c.runs[0].fields.input.value,2);
  assert.equal(t.requests,2);
  assert.equal(t.unobservedDispatches,1);
  assert.deepEqual(t.fields.input,{value:null,observed:21220,missing:1});
  assert.deepEqual(t.fields.cacheWrite,{value:null,observed:33975,missing:2});
  assert.equal(t.fields.elapsedMs.observed,null);
  assert.equal(x.runs[0].model,null);
  for (const f of Object.values(x.fields)) assert.deepEqual(f,{value:null,observed:null,missing:1});
  assert.deepEqual(b.unassigned,[]);
  assert.equal(b.skipped,0);
});

test('identical Codex snapshot repeated with last must not bill twice; equal distinct requests can count',()=>{
  const a = fixture('codex').trim();
  const last = use(21218,251,9472);
  const total = use(42436,502,18944);
  const b = report([run('A','codex')],[cc([a,a,cod(last,total)],[11,12,13])]);
  assert.deepEqual(b.rows.map(r=>r.line),[1,3]);
  assert.equal(b.counts.duplicate,1);
  assert.equal(b.tasks[0].fields.input.value,42436);
});

test('cumulative baseline, positive difference and repeated snapshot are three different outcomes',()=>{
  const a = cod(null,use(80,20,2)), b = cod(null,use(90,22,4));
  const r = report([run('A','codex')],[cc([a,b,b],[11,12,13])]);
  assert.deepEqual(r.rows.map(x=>[x.basis,x.fromMs,x.atMs,x.usage.input,x.usage.cacheRead]),
    [['cumulative-delta',11,12,10,2]]);
  assert.deepEqual(r.counts,{'baseline-only':1,duplicate:1});
  assert.equal(r.tasks[0].requests,0);
  assert.equal(r.tasks[0].spans,1);
  assert.equal(r.tasks[0].fields.elapsedMs.value,null);
});

test('last and cumulative gap: charge only residual plus last; never charge the full snapshot twice',()=>{
  const b = report([run('A','codex')],[cc([cod(null,use(100,20)),cod(use(5,2),use(112,26))],[11,14])]);
  assert.deepEqual(b.rows.map(r=>[r.basis,r.usage.input,r.usage.output]),
    [['cumulative-remainder',7,4],['request',5,2]]);
  assert.equal(b.tasks[0].fields.input.value,12);
});

test('ambiguous directory and boundary cases retain the source row, without time guessing',()=>{
  const input = fixture('claude').trim();
  const b = report([run('A','claude'),run('B','claude',{startMs:15,endMs:25})],
    [src('claude',Array(6).fill(input).join('\n'),[9,10,15,20,25,null].map(mark))]);
  assert.deepEqual(b.rows.map(x=>[x.line,x.dispatch]),[[2,'A'],[4,'B']]);
  assert.deepEqual(b.unassigned.map(x=>[x.line,x.reason,x.usage.input]),
    [[1,'no-match',2],[3,'overlap',2],[5,'no-match',2],[6,'missing-time',2]]);
  assert.equal(b.tasks[0].possiblyUnassigned,2);
  assert.deepEqual(b.tasks[0].fields.input,{value:null,observed:4,missing:0});
  const other = report([run('A','claude',{session:'different'})],
    [src('claude',input,[mark(12,0)]),src('claude',input,[mark(12,0)],{session:'second',cwd:null})]);
  assert.deepEqual(other.unassigned.map(x=>x.reason),['no-match','missing-cwd']);
  assert.equal(other.tasks[0].fields.input.observed,null);
});

test('a cumulative span cannot be forced into its end-time seat',()=>{
  const s = cc([cod(null,use(5,1)),cod(null,use(8,2))],[12,18]);
  const ds = [run('late','codex',{startMs:15})];
  assert.equal(report(ds,[s]).unassigned[0].reason,'crosses-window');
  ds.push(run('early','codex',{endMs:15}));
  assert.equal(report(ds,[s]).unassigned[0].reason,'overlap');
});

test('missing cache is unknown; explicit zero and per-record measured duration are known',()=>{
  const rows = [assistant({input_tokens:0,output_tokens:1},{model:'observed-model'}),
    assistant({input_tokens:2,output_tokens:3,cache_read_input_tokens:0},{model:'observed-model'})];
  const b = report([run('A','claude')],[src('claude',rows.join('\n'),[
    {line:1,atMs:12,elapsedMs:0},{line:2,atMs:13,elapsedMs:4}])]);
  const t = b.tasks[0];
  assert.equal(t.model,'observed-model');
  assert.equal(t.fields.elapsedMs.value,4);
  assert.deepEqual(t.fields.cacheRead,{value:null,observed:0,missing:1});
  assert.deepEqual(t.fields.cacheWrite,{value:null,observed:null,missing:2});
});

test('malformed and unfamiliar archive lines counted, no original text in report',()=>{
  const lines = ['','bad-secret-json',JSON.stringify({type:'other',text:'private-text'}),
    assistant({input_tokens:-1}),assistant({output_tokens:'5'}),fixture('claude')];
  const b = report([],[src('claude',lines.join('\n'))]);
  assert.equal(b.skipped,4);
  assert.deepEqual(b.counts,{'bad-json':1,'unknown-record':1,'invalid-usage':2});
  assert.equal(b.unassigned.length,1);
  assert.equal(JSON.stringify(b).includes('private-text'),false);
  assert.equal(JSON.stringify(b).includes('bad-secret-json'),false);
});

test('duplicate Claude message id versus conflicting revisions; id-less equal observations are not collapsed',()=>{
  const a = assistant({input_tokens:5},{id:'r'}), c = assistant({input_tokens:6},{id:'r'});
  const x = assistant({input_tokens:8});
  const b = report([run('A','claude')],[src('claude',[a,a,c,x,x].join('\n'),[11,12,13,14,15].map(mark))]);
  assert.deepEqual(b.rows.map(r=>r.line),[4,5]);
  assert.equal(b.counts.duplicate,1);
  assert.equal(b.counts['conflicting-request'],2);
});

test('counter reset fails closed; cannot recount old increments by bouncing backward and forward',()=>{
  const lines = [cod(null,use(100,1)),cod(null,use(110,1)),cod(null,use(100,1)),cod(null,use(110,1))];
  const b = report([run('A','codex')],[cc(lines,[11,12,13,14])]);
  assert.equal(b.tasks[0].fields.input.value,10);
  assert.equal(b.counts['counter-discontinuity'],2);
});

test('owner-bound route refuses missing identity, seats, project overrides and mixed-project inputs',()=>{
  const bundle = make([run('private','claude')],[src('claude',fixture('claude'),[mark(12,0)])]);
  let loads = 0;
  const call = createUsageAdapter(()=>{ loads++; return bundle; });
  const denied = (r,code) => assert.throws(()=>call(r),{code});
  for (const who of [undefined,{}, {...identity,role:'seat'}, {...identity,actor:''}, {...identity,project:''}])
    denied({...request,identity:who},'FORBIDDEN');
  denied({...request,body:{identity}},'BAD_REQUEST');
  denied({...request,query:{project:'other'}},'BAD_REQUEST');
  denied({...request,path:'/other'},'NOT_FOUND');
  assert.equal(loads,0);
  denied({...request,identity:{...identity,project:'foreign'}},'FORBIDDEN');
  denied({...request,identity:{...identity,actor:'stranger'}},'FORBIDDEN');
  for (const row of [bundle.sources[0],bundle.dispatches[0]]) {
    row.project = 'foreign';
    assert.throws(()=>call(request),/invalid usage archive/);
    row.project = project;
  }
  assert.equal(call(request).rows.length,1);
});

test('one ordered source per session and CLI; never accept ambiguous input identifiers or relative paths',()=>{
  const ds = [run('A','codex')], ss = [src('codex',fixture('codex'))];
  assert.throws(()=>report([...ds,...ds],ss),/invalid usage archive/);
  assert.throws(()=>report(ds,[...ss,...ss]),/invalid usage archive/);
  assert.throws(()=>report(ds,[{...ss[0],cwd:'../secret'}]),/invalid usage archive/);
  assert.throws(()=>report(ds,[{...ss[0],marks:[{line:9,atMs:10}]}]),/invalid usage archive/);
});

test('partial or malformed snapshots between valid ones cannot rebill known counts',()=>{
  const both = cod(use(8,1),use(8,1));
  const wrong = cod(null,{input_tokens:'bad'});
  const b = report([run('A','codex')],[cc([both,wrong,both,cod(use(4,1),null),
    cod(use(4,1),use(12,2)),cod(use(1,1),use(13,3))],[10,11,12,13,14,15])]);
  assert.deepEqual(b.rows.map(r=>r.usage.input),[8,4,1]);
  assert.deepEqual(b.counts,{'invalid-usage':1,duplicate:1,reanchor:1});
});

test('native UTC timestamp admits an exact point; malformed calendar dates stay unassigned',()=>{
  const good = JSON.parse(fixture('claude'));
  const b = report([run('A','claude')],[src('claude',[
    JSON.stringify({...good,timestamp:'1970-01-01T00:00:00.012Z'}),
    JSON.stringify({...good,timestamp:'2025-02-30T00:00:00Z'})
  ].join('\n'))]);
  assert.deepEqual(b.rows.map(r=>r.atMs),[12]);
  assert.equal(b.unassigned[0].reason,'missing-time');
});

test('a changing terminal directory supports explicit point evidence, not an assumed span directory',()=>{
  const s = src('codex',[cod(use(5,1),use(5,1)),cod(null,use(7,1)),cod(use(1,1),use(8,2))].join('\n'),
    [{line:1,atMs:11,cwd:'/one'},{line:2,atMs:12,cwd:'/two'},{line:3,atMs:13,cwd:'/two'}],{cwd:null});
  const b = report([run('A','codex',{cwd:'/one'}),run('B','codex',{cwd:'/two'})],[s]);
  assert.deepEqual(b.rows.map(r=>r.dispatch),['A','B']);
  assert.deepEqual(b.unassigned.map(r=>[r.reason,r.usage.input]),[['missing-cwd',2]]);
  assert.throws(()=>report([],[{...s,cwd:'/one'}]),/invalid usage archive/);
});

test('two projects with colliding task/seat/session/cwd still have independent reports',()=>{
  const clips = new Map();
  for (const [p,owner,n] of [['p1','u1',3],['p2','u2',55]]) {
    clips.set(p,{project:p,owner,dispatches:[run('A','claude',{project:p})],
      sources:[src('claude',assistant({input_tokens:n}),[mark(12,0)],{project:p})]});
  }
  const handler = createUsageAdapter(p=>clips.get(p));
  for (const [p,actor,n] of [['p1','u1',3],['p2','u2',55]]) {
    const b = handler({...request,identity:{project:p,actor,role:'owner'}});
    assert.deepEqual(b.rows.map(r=>r.usage.input),[n]);
  }
  assert.throws(()=>handler({...request,identity:{project:'p2',actor:'u1',role:'owner'}}),{code:'FORBIDDEN'});
});
