import './own-home.mjs'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { boot, gitIn, handed, seat, until } from './tasks-fixture.mjs'

const target = { project:'one', task:'T1' }
const models = async x => (await x.cards()).filter(c=>c.type==='dispatch').map(c=>c.model??null)
const start = x => x.ask('tasks.start',{project:'one',id:'T1',text:'Check the model evidence',seat:'claude'})

// Actual host receipts, isolated CLI transcript fixtures. No native agent is started.
async function submit(x,term) {
  const git=gitIn(term.cwd,join(x.root,'home'))
  writeFileSync(join(term.cwd,'changes.txt'),randomUUID())
  git('add','changes.txt');git('commit','-qm','A change')
  const candidate=await seat(term,['candidate','ready'])
  const receipt=await seat(term,['receipt','--done'],'results\n')
  assert.equal(candidate.code,0);assert.equal(receipt.code,0)
  term.status='idle'
  return JSON.parse(receipt.out)
}
function transcript(x,term,receipt,model) {
  const sessionId=randomUUID(), user=randomUUID(), tool=randomUUID(), call=randomUUID()
  const dir=join(x.root,'native',term.cwd.replace(/[^A-Za-z0-9]/g,'-'))
  mkdirSync(dir,{recursive:true})
  const base={sessionId,cwd:term.cwd,entrypoint:'cli',isSidechain:false,timestamp:new Date().toISOString()}
  const rows=[
    {...base,type:'user',uuid:user,parentUuid:null,message:{role:'user',content:term.typed[0]}},
    {...base,type:'assistant',uuid:tool,parentUuid:user,message:{role:'assistant',model,content:[
      {type:'tool_use',id:call,name:'Bash',input:{command:'echo results | murcott receipt --done'}}]}},
    {...base,type:'user',uuid:randomUUID(),parentUuid:tool,message:{role:'user',content:[
      {type:'tool_result',tool_use_id:call,content:JSON.stringify(receipt),is_error:false}]}}
  ]
  const write=()=>writeFileSync(join(dir,sessionId+'.jsonl'),rows.map(row=>JSON.stringify(row)+'\n').join(''))
  return {rows,write}
}

test('the model belongs to the CLI action that produced this exact receipt, including after reuse and restart',async t=>{
  const x=await boot(t)
  await start(x)
  const a=await handed(x),ack=await submit(x,a)
  assert.deepEqual(await models(x),[null])
  const first=transcript(x,a,ack,'claude-fixture-a')
  first.write()
  assert.deepEqual(await models(x),['claude-fixture-a'])
  const reported=await x.cards()
  assert.ok(!JSON.stringify(reported).includes(first.rows[0].sessionId))
  await until(async()=> (await x.cards()).some(c=>c.type==='check'&&c.state==='passed'))
  const cand=(await x.cards()).find(c=>c.type==='candidate').cand
  await x.ask('tasks.judge',{...target,id:'back',cand,verdict:'FAIL',text:'New change requested',seen:[],judged:null})
  await x.ask('tasks.dispatch',{...target,id:'again',seat:'claude',role:'dev',start:true})
  const b=await handed(x,2),again=await submit(x,b)
  assert.equal(a.cwd,b.cwd)
  transcript(x,b,ack,'claude-previous').write()
  assert.deepEqual(await models(x),['claude-fixture-a',null])
  transcript(x,b,again,'claude-fixture-b').write()
  await x.restart()
  assert.deepEqual(await models(x),['claude-fixture-a','claude-fixture-b'])
})

test('unrelated, synthetic, nested, unacknowledged or conflicting transcript entries cannot name a dispatch model', async t=>{
  const x=await boot(t)
  await start(x)
  const term=await handed(x),ack=await submit(x,term)
  for(const change of [
    rows=>{rows[0].message.content='Different prompt'},
    rows=>{rows[1].isSidechain=true},rows=>{rows[1].agentId='helper'},
    rows=>{rows[1].message.model='<synthetic>'},rows=>{rows[1].message.model='unknown'},
    rows=>{rows[1].message.content[0].input.command='murcott receipt --blocked'},
    rows=>{rows[1].message.content[0].input.command='echo murcott receipt --done'},
    rows=>{rows[1].message.content[0].input.command='murcott receipt --done-wrong'},
    rows=>{rows[1].message.content[0].name='Other'},rows=>{rows[0].rowSource='harness'},
    rows=>{rows[1].entrypoint='sdk-cli'},rows=>{rows[1].cwd=x.root},
    rows=>{rows[2].sessionId=randomUUID()},rows=>{rows[2].parentUuid=randomUUID()},
    rows=>{rows[2].message.content[0].is_error=true},rows=>{rows[2].message.content[0].tool_use_id='unrelated'},
    rows=>{rows[2].message.content[0].content=JSON.stringify({...ack,inserted:false})}
  ]){
    const bad=transcript(x,term,ack,'claude-not-evidence')
    change(bad.rows);bad.write()
  }
  assert.deepEqual(await models(x),[null])
  transcript(x,term,ack,'claude-fixture-a').write()
  assert.deepEqual(await models(x),['claude-fixture-a'])
  transcript(x,term,ack,'claude-fixture-b').write()
  assert.deepEqual(await models(x),[null])
})
