import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { fixture } from './seat-fixtures/driver.mjs'
import { openSeatStore } from '../core/seat/store.mjs'
import { createBotChats } from '../core/bots/chats.mjs'
import { seatStatus } from '../core/agent/status.mjs'

const start = (x, p) => x.put('UserPromptSubmit', { prompt_id:p, prompt:'work' })
const item = id => ({ id, type:'shell', status:'running' })
const stop = (x, p, ids, extra = {}, at) => x.put('Stop', {
  prompt_id:p, background_tasks:ids?.map(item), ...extra
}, 'a', at)
const tool = (x, id, fields = {}, at) => x.put('PostToolUse', {
  tool_name:'Bash', tool_use_id:'call-' + id, tool_response:{ backgroundTaskId:id }, ...fields
}, 'a', at)
const ids = x => x.seat().background.map(b => b.id)
function setup(t) {
  const x = fixture(t)
  x.put('SessionStart'); start(x,'first')
  return x
}

for (const [name, pid, extra] of [
  ['previous turn','first',{}], ['missing prompt',null,{}],
  ['child with the parent prompt','second',{ agent_id:'worker' }]
]) test('an empty Stop cannot clear the seat: ' + name, async t => {
  const x = setup(t)
  stop(x,'first',['kept']); start(x,'second'); stop(x,pid,[],extra); await x.tick()
  assert.deepEqual(ids(x), ['kept'])
  assert.equal(x.seat().promptId,'second')
  stop(x,'second',[]); await x.tick()
  assert.deepEqual(ids(x), [])
})

test('a duplicate Stop does not reinstate a task after a later empty snapshot', async t => {
  const x = setup(t)
  stop(x,'first',['over']); start(x,'second'); stop(x,'second',[]); await x.tick()
  x.restart(); stop(x,'first',['over']); await x.tick()
  assert.deepEqual(ids(x), [])
})

test('a delayed tool receipt from before the snapshot cannot resurrect a task after restart', async t => {
  const x = setup(t)
  stop(x,'first',[],{},210); await x.tick(); x.restart()
  tool(x,'gone',{ agent_id:'worker' },190); await x.tick()
  assert.deepEqual(ids(x), [])
})

test('a distinct child start newer than an arriving snapshot survives the snapshot', async t => {
  const x = setup(t)
  tool(x,'after',{ agent_id:'worker' },220); await x.tick(); x.restart()
  stop(x,'first',[],{},210); await x.tick()
  assert.deepEqual(ids(x), ['after'])
  start(x,'second'); stop(x,'second',[],{},230); await x.tick()
  assert.deepEqual(ids(x), [])
})

test('a repeated tool receipt in another spool file does not bring completed work back', async t => {
  const x = setup(t)
  tool(x,'once',{ agent_id:'worker' },201); stop(x,'first',[],{},210); await x.tick()
  x.restart(); tool(x,'once',{ agent_id:'worker' },230); await x.tick()
  assert.deepEqual(ids(x), [])
})

test('a late main tool receipt with a closed prompt does not reopen its authoritative snapshot', async t => {
  const x = setup(t)
  stop(x,'first',[],{},210); start(x,'second'); tool(x,'late',{ prompt_id:'first' },250)
  await x.tick(); assert.deepEqual(ids(x), [])
})

test('an old session cannot replace a live list; a missing list is not an empty one', async t => {
  const x = setup(t)
  tool(x,'child',{ agent_id:'worker' }); stop(x,'first',undefined)
  x.put('SessionEnd',{ reason:'resume' }); x.put('SessionStart',{ session_id:'next', source:'resume' })
  stop(x,'first',[]); await x.tick(); x.restart()
  assert.deepEqual(ids(x), ['child'])
  x.put('UserPromptSubmit',{ session_id:'next', prompt_id:'new', prompt:'work' })
  stop(x,'new',[],{ session_id:'next' }); await x.tick(); assert.deepEqual(ids(x), [])
})

for (const end of ['StopFailure','Interrupt']) test(end + ' leaves live evidence; confirmed terminal loss clears it', async t => {
  const x = setup(t)
  tool(x,'alive'); x.put(end,{ prompt_id:'first' }); await x.tick()
  assert.deepEqual(ids(x), ['alive'])
  x.terminal.inspect = async () => null
  await x.tick(); assert.deepEqual(ids(x), ['alive'])
  x.terminal.inspect = async () => ({ alive:false })
  await x.tick(); x.restart()
  assert.deepEqual(ids(x), [])
  assert.notEqual(seatStatus(x.seat())?.workingMode,'monitoring')
})

test('a confirmed terminal loss clears an idle seat and late hooks cannot revive its list', async t => {
  const x = setup(t)
  stop(x,'first',['live']); await x.tick()
  x.states.get('a').alive = false; await x.tick()
  assert.deepEqual(ids(x), [])
  tool(x,'late'); await x.tick()
  assert.deepEqual(ids(x), [])
})

test('a snapshot uses unique nonblank identities without crowding out the fourth label', async t => {
  const x = setup(t)
  stop(x,'first',['z','z',' ','b','c','d']); await x.tick()
  assert.deepEqual(ids(x), ['z','b','c','d'])
  assert.deepEqual(seatStatus(x.seat()).backgroundCommands, ['shell','shell','shell','shell'])
})

test('an acknowledged failure with work behind it is not reported as a successful main agent', () => {
  const s = { state:'idle', updatedAt:40, background:[{ id:'a', type:'shell' }] }
  const view = seatStatus(s,null,{ kind:'error', held:false })
  assert.equal(view.state,'working')
  assert.notEqual(view.mainAgent?.outcome,'success')
  assert.notEqual(view.mainAgent?.failure?.held,true)
})

function permission() {
  let pending = false, seat = { id:'s', state:'idle', hookState:'idle', subagents:[], background:[item('b')] }, box = []
  const bot = { id:'bot', agent:'claude', chatSessionId:'chat', folderWorkspaceId:'folder' }
  const bots = { list:() => [bot], chats:{ renewing:() => pending ? [{ botId:bot.id, seatId:'s' }] : [],
    permission:() => { pending = true }, of:() => ({ seatId:'s' }), seatOf:() => 's' } }
  const book = { list:() => ({ tabs:[{ type:'terminal', parentTabId:'s', launchAgent:true }] }) }
  const driver = { subscribe() {}, seats:() => [seat], outbox:() => box }
  let resumed, checking
  const entered = new Promise(resolve => { checking = resolve })
  const gate = new Promise(resolve => { resumed = resolve })
  const chats = createBotChats({ bots, book, driver, rescan:async () => { checking(); await gate; return ['claude'] } })
  return { get:() => chats.permissionOf('chat'), pending:() => { pending = true },
    seat:s => { seat = { ...seat,...s } }, box:v => { box = v }, entered, resumed }
}
test('behind is true only for an outstanding pick with no additional blocker', () => {
  const x = permission()
  assert.deepEqual([x.get().waits,x.get().behind],[false,false])
  x.pending(); assert.equal(x.get().behind,true)
  x.seat({ subagents:[{ id:'helper' }] }); assert.equal(x.get().behind,false)
  x.seat({ subagents:[], fault:'not_ready' }); assert.equal(x.get().behind,false)
  x.seat({ fault:null }); x.box([{ status:'queued' }]); assert.equal(x.get().behind,false)
})

test('during rescan a still-unapplied permission pick is still waiting', async () => {
  const x = permission(); x.seat({ background:[] })
  const changing = x.get().change('ask')
  await x.entered
  try { assert.equal(x.get().waits,true) }
  finally { x.seat({ background:[item('b')] }); x.resumed(); await changing }
  assert.deepEqual([x.get().waits,x.get().behind],[true,true])
})

test('an existing pre-background database gains the column on disk without losing its seat', t => {
  const dir = mkdtempSync(join(tmpdir(),'seat-care-')), path = join(dir,'old.sqlite')
  t.after(() => rmSync(dir,{ recursive:true, force:true }))
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE seats(id TEXT PRIMARY KEY,handle TEXT,hooks INTEGER,state TEXT,hookState TEXT,
    sessionId TEXT,promptId TEXT,fault TEXT,updatedAt INTEGER) STRICT;
    INSERT INTO seats VALUES('s','{}',1,'idle','idle','session',null,null,49)`)
  db.close()
  for (let n = 0; n < 2; n++) {
    const s = openSeatStore(path)
    try { assert.deepEqual([s.seat('s').sessionId,s.seat('s').updatedAt,s.seat('s').background],['session',49,[]]) }
    finally { s.close() }
  }
})

test('a delayed failure of an earlier turn does not permanently block a later mode change', async t => {
  const x = setup(t)
  stop(x,'first',['left']); start(x,'second')
  x.put('StopFailure',{ prompt_id:'first' }); await x.tick()
  assert.equal(x.seat().promptId,'second'); assert.equal(x.seat().fault,null)
  stop(x,'second',[]); await x.tick()
  assert.deepEqual([ids(x),x.seat().state],[[],'idle'])
})

test('resuming a previously seen session keeps live tasks and admits its next snapshot', async t => {
  const x = setup(t); await x.tick()
  const original = x.seat().sessionId
  stop(x,'first',['left']); x.put('SessionEnd',{ reason:'clear' })
  x.put('SessionStart',{ session_id:'next', source:'clear' }); await x.tick()
  x.put('SessionEnd',{ session_id:'next', reason:'resume' })
  x.put('SessionStart',{ session_id:original, source:'resume' }); await x.tick()
  assert.deepEqual([x.seat().sessionId,ids(x)],[original,['left']])
  start(x,'returned'); stop(x,'returned',[]); await x.tick()
  assert.deepEqual(ids(x), [])
})

test('a non-string optional prompt on a tool does not stall ingestion of the next snapshot', async t => {
  const x = setup(t)
  tool(x,'positive',{ prompt_id:{ unexpected:true } })
  await x.tick(); assert.deepEqual(ids(x), ['positive'])
  stop(x,'first',[]); await x.tick(); assert.deepEqual(ids(x), [])
})

test('a Stop hook of the person’s that sends the CLI on: the same turn goes on and stops again', async t => {
  const x = setup(t)
  stop(x,'first',['old'],{},210); await x.tick(); assert.equal(x.seat().promptId,null)
  tool(x,'more',{ prompt_id:'first' },220); await x.tick(); assert.deepEqual(ids(x), ['old','more'])
  x.restart()
  stop(x,'first',['more'],{ stop_hook_active:true },230); await x.tick(); assert.deepEqual(ids(x), ['more'])
  stop(x,'first',[],{ stop_hook_active:true },240); await x.tick(); assert.deepEqual(ids(x), [])
})

test('a sent message whose own turn fails is settled, also when another turn has begun', async t => {
  const x = fixture(t)
  x.put('SessionStart'); x.enqueue('mine'); await x.tick()
  x.put('UserPromptSubmit',{ prompt:'mine', prompt_id:'m' }); x.put('UserPromptSubmit',{ prompt:'typed', prompt_id:'n' })
  x.put('StopFailure',{ prompt_id:'m', error:'server_error' }); await x.tick()
  assert.equal(x.rows()[0].status,'failed')
})
