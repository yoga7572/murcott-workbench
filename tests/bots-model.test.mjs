import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { registerBotsRpc } from '../core/bots/rpc.mjs'
import { createSessions } from '../core/session/journal.mjs'
import { sendRequest } from './session-fixtures/harness.mjs'
import { transcript as recorded } from './session-fixtures/transcript.mjs'
import { chatWorld } from './bots-fixtures/chat.mjs'
import { ownerWire } from './bots-fixtures/wire.mjs'
import { until } from './patience.mjs'

const conversation = '11111111-2222-4333-8444-555555555555'
async function world(t, launch = { model:'opus' }) {
  const x = await chatWorld(t), bot = x.bots.create({name:'Lime',launch})
  const { sessionId } = await x.chats.open({botId:bot.id}), key = {botId:bot.id,sessionId}
  const wire = ownerWire(); t.after(wire.close)
  registerBotsRpc(wire.host,x.bots,{chats:x.chats})
  const history = recorded(t,conversation), transcript=history.path, spool = join(x.dir,'agent','spool')
  mkdirSync(spool,{ recursive:true })
  history.start()
  let n=0
  const seat = () => x.chats.seatOf(sessionId)
  async function tick() {
    x.timer.ring(500)
    await until(() => x.timer.lengths().includes(500))
  }
  async function hook(name, fields={}) {
    const id=seat(), count=x.agents.seats.eventsAfter(id).length
    if (name==='UserPromptSubmit') history.user(Date.now(),fields.prompt_id,fields.prompt)
    if (name==='Stop' && fields.last_assistant_message) history.say(Date.now(),fields.last_assistant_message)
    writeFileSync(join(spool,String(++n).padStart(6,'0')+'.json'),JSON.stringify({ seat:id,at:Date.now(),
      event:{session_id:conversation,transcript_path:transcript,hook_event_name:name,...fields} }))
    // Closing the previous pane may already have a tick in flight.
    await until(async () => { await tick(); return x.agents.seats.eventsAfter(id).length>count })
  }
  await hook('SessionStart', {source:'startup', model:'observed-first'})
  const begin = (p='p') => hook('UserPromptSubmit',{prompt:'hello',prompt_id:p})
  const end = (fields={}) => hook('Stop',{prompt_id:'p',...fields})
  const start = () => hook('SessionStart',{source:'resume'})
  return {x,key,bot,wire,seat,tick,transcript,hook,begin,end,start,
    mode:()=>x.chats.permissionOf(sessionId), status:()=>x.chats.modelStatus(key),
    pick:model=>x.chats.switchModel({...key,model}), cancel:()=>x.chats.switchModel({...key,cancel:true})}
}
const arg = (spec,name) => {
  const i = spec.argv.indexOf(name)
  return i < 0 ? null : spec.argv[i+1]
}

test('Home alone resumes, once, without touching settings, typing a command or reporting a permission change', async t => {
  const { x,key,wire,bot,begin,end,start,seat } = await world(t,{model:'opus',options:{effort:'medium'}})
  const status = () => wire.ok('bots.chat.modelStatus',key)
  const pick = model => wire.ok('bots.chat.switchModel',{...key,model})
  assert.deepEqual(await status(),{state:'unavailable',model:'opus',pendingModel:null,reason:'noResume'})
  await begin(); await end()
  const before = seat()
  x.chats.update({botId:bot.id,updates:{setupEdit:{model:'fable'}}})
  assert.deepEqual(await pick('opus'),{state:'ready',model:'opus',pendingModel:null})
  assert.equal(x.started.length,1)
  assert.deepEqual(await pick('sonnet'),{state:'restarting',model:'opus',pendingModel:'sonnet'})
  assert.notEqual(seat(),before)
  assert.deepEqual(x.renewed,[])
  assert.equal(x.started.length,2)
  const spec = x.started[1]
  assert.equal(arg(spec,'--resume'),conversation)
  assert.equal(arg(spec,'--model'),'sonnet')
  assert.equal(arg(spec,'--effort'),'medium')
  assert.doesNotMatch(spec.argv.join(' '),/Starting a new one|\/model/)
  await start()
  assert.deepEqual(await status(),{state:'ready',model:'sonnet',pendingModel:null})
  assert.deepEqual(x.renewed,[{sessionId:key.sessionId,seatId:seat(),model:'sonnet'}])
  assert.equal(x.bots.list()[0].launch.model,'fable')
  assert.deepEqual(x.typed,[])
  assert.equal(x.live.size,1)
  assert.deepEqual(await pick(null),{state:'restarting',model:'sonnet',pendingModel:null})
  assert.equal(arg(x.started[2],'--model'),null)
  assert.equal(arg(x.started[2],'--resume'),conversation)
  await start()
  assert.deepEqual(await status(),{state:'ready',model:null,pendingModel:null})
  assert.deepEqual(x.renewed.at(-1),{sessionId:key.sessionId,seatId:seat(),model:null})
})

test('the pending model outlives the host and shares one safe restart with a pending permission', async t => {
  const { x,key,begin,end,pick,status,mode,start,seat } = await world(t)
  await begin()
  assert.deepEqual(await pick('sonnet'),{state:'waiting',reason:'turn',model:'opus',pendingModel:'sonnet'})
  assert.equal(mode().waits,false)
  await mode().change('ask')
  assert.equal(mode().waits,true)
  await x.restart()
  assert.equal(status().pendingModel,'sonnet')
  assert.equal(mode().waits,true)
  await end()
  await until(()=>status().state==='restarting' && x.started.length===2)
  assert.equal(arg(x.started[1],'--model'),'sonnet')
  assert.equal(arg(x.started[1],'--permission-mode'),'default')
  await start()
  assert.equal(mode().waits,false)
  assert.equal(status().model,'sonnet')
  assert.deepEqual(x.renewed,[{sessionId:key.sessionId,seatId:seat(),mode:'ask',model:'sonnet'}])
  await mode().change('accept-edits')
  assert.equal(arg(x.started[2],'--model'),'sonnet')
  assert.equal(x.bots.list()[0].launch.model,'opus')
})

test('owner can withdraw a waiting change to CLI default without withdrawing permission', async t => {
  const {x,begin,end,pick,cancel,status,mode} = await world(t)
  await begin()
  await mode().change('ask')
  assert.deepEqual(await pick(null),{state:'waiting',reason:'turn',model:'opus',pendingModel:null})
  await cancel()
  assert.equal(mode().waits,true)
  assert.equal(status().state,'ready')
  await end()
  await until(()=>x.renewed.length===1)
  assert.equal(arg(x.started[1],'--model'),'opus')
  assert.equal(x.renewed[0].mode,'ask')
  assert.ok(!Object.hasOwn(x.renewed[0],'model'))
})

test('work left behind, an outstanding approval and the queue each keep the old terminal alive', async t => {
  const {x,hook,begin,end,pick,status,seat,start,tick} = await world(t)
  await begin()
  await hook('PermissionRequest',{prompt_id:'p',tool_name:'Bash',tool_input:{command:'pwd'}})
  assert.equal((await pick('haiku')).reason,'approval')
  await end({background_tasks:[{id:'b1',type:'shell',status:'running'}]})
  assert.equal(status().reason,'background')
  const row=x.agents.seats.enqueue(seat(),'later')
  x.agents.seats.hold(row.id,'edit',10_000)
  await hook('UserPromptSubmit',{prompt:'<task-notification>b1</task-notification>',prompt_id:'q'})
  await end({prompt_id:'q',background_tasks:[]})
  assert.equal(status().reason,'queue')
  assert.equal(x.started.length,1)
  assert.equal(x.agents.seats.cancel(row.id),true)
  await tick()
  await until(()=>x.started.length===2)
  await start()
  assert.equal(status().model,'haiku')
  assert.deepEqual(x.typed,[])
})

test('unavailable source, invalid settings and non-Home callers never change a terminal', async t => {
  const {x,key,wire,begin,end,transcript} = await world(t,{model:'opus',options:{effort:'medium'}})
  const send = p => wire.send('bots.chat.switchModel',p)
  assert.equal((await send({...key,model:'sonnet'})).ok,false)
  await begin(); await end()
  for (const fields of [{model:'haiku'},{model:'--bad'},{model:'unknown'},{model:'sonnet',cancel:true},{cancel:false},
    {sessionId:'room',model:'sonnet'},{model:'sonnet',seatId:'s'}]) assert.equal((await send({...key,...fields})).ok,false)
  const handlers=new Map()
  registerBotsRpc({method:(name,fn)=>handlers.set(name,fn),stream(){}},x.bots,{chats:x.chats})
  for (const kind of ['bot','paired-device']) for (const name of ['switchModel','modelStatus'])
    assert.throws(()=>handlers.get('bots.chat.'+name)({...key,model:'sonnet'},{caller:{kind}}),{code:'forbidden'})
  renameSync(transcript,transcript+'.gone')
  assert.equal((await wire.ok('bots.chat.modelStatus',key)).reason,'noResume')
  assert.equal((await send({...key,model:'sonnet'})).ok,false)
  assert.equal(x.started.length,1)
  assert.deepEqual(x.typed,[])
})

test('missing CLI keeps the old seat, reports failure and accepts a fresh explicit retry', async t => {
  const {x,begin,end,pick,start,status,seat} = await world(t)
  await begin(); await end()
  const was=seat(), found=x.installed
  x.installed={}
  assert.equal((await pick('sonnet')).state,'failed')
  assert.equal(status().reason,'restartFailed')
  assert.equal(seat(),was)
  assert.equal(x.started.length,1)
  x.installed=found
  assert.equal((await pick('sonnet')).state,'restarting')
  await start()
  assert.equal(status().model,'sonnet')
  assert.equal(x.started.length,2)
})

test('the session has exactly one receipt, no guessed model or stale effort, and keeps its earlier turns', async t => {
  const {x,begin,end,pick,start,hook,key,seat}=await world(t)
  const {sessionId}=key
  const open=()=>createSessions({ db:join(x.dir,'session.db'),driver:x.agents.seats,seatOf:x.chats.seatOf,
    sessionOf:x.chats.sessionOf,chatOf:x.chats.chatOf,permissionOf:x.chats.permissionOf })
  let sessions=open()
  t.after(()=>sessions.close())
  x.notice = event => sessions.renewed(event)
  const page=()=>sessions.history({sessionId,direction:'tail'}).page
  const notes=()=>page().items.filter(i=>i.body.kind==='status').map(i=>i.body.text)
  const current=()=>sessions.options({sessionId}).current
  await begin()
  await end({model:'old-model',effort:{level:'medium'},last_assistant_message:'kept'})
  assert.deepEqual(current().runs,{model:'old-model',effort:'medium'})
  const turn=page().items.find(i=>i.body.kind==='turn').itemId
  await pick('sonnet')
  sessions.sync()
  assert.deepEqual(notes(),[])
  assert.deepEqual(current().runs,{})
  assert.equal((await sessions.send(sendRequest(sessionId,'race',page().fence,'too early'))).ok,false)
  assert.equal(x.agents.seats.outbox(seat()).length,0)
  await start()
  assert.deepEqual(current().runs,{})
  assert.deepEqual(notes(),['已用模型 sonnet 接續重開 Claude Code。'])
  sessions.close()
  sessions=open()
  sessions.sync()
  assert.ok(page().items.some(i=>i.itemId===turn))
  await hook('UserPromptSubmit',{prompt:'hello again',prompt_id:'q',model:'actually-reported'})
  assert.deepEqual(current().runs,{model:'actually-reported'})
  await end({prompt_id:'q'})
  await pick(null)
  await start()
  assert.deepEqual(notes(),['已用模型 sonnet 接續重開 Claude Code。','已用預設模型接續重開 Claude Code。'])
})

test('an unexpected provider session never counts as a successful model switch', async t => {
  const { x,begin,end,pick,hook,status }=await world(t)
  await begin(); await end(); await pick('sonnet')
  await hook('SessionStart',{source:'startup',session_id:'11111111-2222-4333-8444-999999999999'})
  assert.equal(status().state,'failed')
  assert.deepEqual(x.renewed,[])
  assert.deepEqual(x.typed,[])
})

test('a failed terminal creation restores the prior model with the same conversation and no success notice', async t => {
  const { x,begin,end,pick,start,status }=await world(t)
  await begin(); await end()
  const create=x.book.createTerminal
  let once=true
  x.book.createTerminal=(...args)=>{
    if (once) { once=false; return Promise.reject(Error('synthetic terminal unavailable')) }
    return create(...args)
  }
  await pick('sonnet')
  assert.equal(x.live.size,1)
  assert.equal(arg(x.started[1],'--model'),'opus')
  assert.equal(arg(x.started[1],'--resume'),conversation)
  await start()
  assert.equal(status().state,'failed')
  assert.deepEqual(x.renewed,[])
  assert.deepEqual(x.typed,[])
})

test('a later settings edit applies only on the next independent launch',async t=>{
  const { x,begin,end,pick,start,status,bot,seat }=await world(t)
  await begin(); await end(); await pick('sonnet'); await start()
  x.chats.update({botId:bot.id,updates:{setupEdit:{model:'haiku'}}})
  assert.equal(status().model,'sonnet')
  assert.equal(x.started.length,2)
  await x.book.closeTab({...x.where(bot),tabId:seat()})
  await x.chats.open({botId:bot.id})
  assert.equal(arg(x.started[2],'--model'),'haiku')
})

test('a legacy Home without a launch snapshot never infers it from a settings edit', async t => {
  const {x,begin,end,status,bot,pick,start}=await world(t)
  await begin(); await end()
  const db=new DatabaseSync(x.db)
  try { db.prepare('UPDATE bot_chats SET homeLaunch=NULL WHERE botId=?').run(bot.id) } finally { db.close() }
  x.chats.update({botId:bot.id,updates:{setupEdit:{model:'haiku'}}})
  assert.deepEqual(status(),{state:'ready',model:null,modelKnown:false,pendingModel:null})
  await pick(null)
  assert.equal(x.started.length,2)
  await start()
  assert.deepEqual(status(),{state:'ready',model:null,pendingModel:null})
})

test('a request never crosses a clear, even if a different provider turn is now resumable', async t=>{
  const {x,begin,pick,hook,status,seat}=await world(t)
  await begin()
  const id=seat()
  await pick('sonnet')
  await hook('SessionStart',{source:'clear',session_id:'11111111-2222-4333-8444-999999999999'})
  assert.equal(status().state,'failed')
  assert.equal(seat(),id)
  assert.equal(x.started.length,1)
  assert.deepEqual(x.renewed,[])
})

test('queued work arriving during preflight leaves the original CLI alive and allows cancellation', async t=>{
  const {x,begin,end,pick,status,seat,cancel}=await world(t)
  await begin(); await end()
  const id=seat()
  const found=x.installed
  let release
  x.installed=new Promise(resolve=>{release=resolve})
  const pending=pick('sonnet')
  assert.equal(status().state,'restarting')
  const row=x.agents.seats.enqueue(id,'queued')
  release(found)
  assert.equal((await pending).state,'waiting')
  assert.equal(status().reason,'queue')
  assert.equal(seat(),id)
  assert.equal(x.started.length,1)
  await cancel()
  assert.equal(x.agents.seats.cancel(row.id),true)
  assert.equal(status().state,'ready')
  assert.deepEqual(x.typed,[])
})

test('duplicate clicks and host restart while waiting for the hook are idempotent', async t=>{
  const {x,begin,end,pick,status,start}=await world(t)
  await begin(); await end()
  const first=pick('sonnet'), second=pick('sonnet')
  assert.equal((await second).state,'restarting')
  assert.equal((await first).state,'restarting')
  await x.restart()
  assert.equal(status().state,'restarting')
  await start()
  assert.equal(status().model,'sonnet')
  assert.equal(x.started.length,2)
  assert.equal(x.renewed.length,1)
})
