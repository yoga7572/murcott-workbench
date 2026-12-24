// A turn that ended without its answer: which kind it was, what the chat and the lists say of it, and the
// button that has the seat take messages again.
import test from 'node:test'
import assert from 'node:assert/strict'
import { errorLine, failureOf, turnEnd } from '../core/session/ending.mjs'
import { journalSchemas as schema } from '../core/session/lib/session-lib.generated.mjs'
import { samples } from './seat-fixtures/driver.mjs'
import { harness, sendRequest } from './session-fixtures/harness.mjs'
import { failures, RESETS } from './session-fixtures/failures.mjs'
import { transcript } from './session-fixtures/transcript.mjs'

const id = 'session-a'
const lineOf = ({text,line}) => errorLine({type:'assistant',isApiErrorMessage:true,message:{content:[{type:'text',text}]},...line})
const failed = f => failureOf(f.hook,lineOf(f))

test('每一種結束各歸一種；重置時間只在 CLI 自己給了才有',() => {
  const kinds = Object.fromEntries(Object.entries(failures).map(([name,f]) => [name,failed(f).kind]))
  assert.deepEqual(kinds,{usage:'usage',credits:'usage',idle:'timeout',timedOut:'timeout',dropped:'error',busy:'error',signedOut:'error'})
  assert.deepEqual(failed(failures.usage),{kind:'usage',reason:failures.usage.text,resetsAt:RESETS*1000})
  assert.equal('resetsAt' in failureOf(failures.usage.hook),false,'句子裡的時間不拿來猜')
  assert.equal(failureOf({error:'billing_error'}).kind,'usage')
  for (const [payload,reason] of [[{},null],[{error:'unknown'},null],[{error:'unknown',last_assistant_message:'API Error: 400 …'},'API Error: 400 …'],[{error:'new_kind'},'new_kind']])
    assert.deepEqual(failureOf(payload),{kind:'other',reason})
  assert.equal(errorLine({type:'assistant',message:{content:[]}}),null)
})

test('turnEnd：正常、出錯、額度、逾時、被停止、被取消；別的事件不算結束',() => {
  const end = (name,payload = {},line) => turnEnd({name,payload},line)
  assert.equal(end('Stop'),'normal')
  assert.deepEqual(['dropped','usage','idle'].map(n => end('StopFailure',failures[n].hook,lineOf(failures[n]))),['error','usage','timeout'])
  assert.equal(end('StopFailure'),'error')
  assert.deepEqual([{},{source:'user',reason:'stop'}].map(p => end('Interrupt',p)),['stopped','stopped'])
  assert.deepEqual([{source:'user',reason:'permission_denied'},{source:'system',reason:'other'},{source:'session',reason:'stop'}].map(p => end('Interrupt',p)),
    ['cancelled','cancelled','cancelled'])
  assert.deepEqual([end('UserPromptSubmit'),end('SessionEnd'),turnEnd(undefined)],[null,null,null])
})

// One chat whose CLI also writes its conversation file; `reopen` gives the conversation the seat 'c'.
async function chat(t) {
  const h = harness(t), cli = samples[0].session_id, f = transcript(t,cli), time = {now:1000}, w = {opened:[],fail:false}
  h.j.close(); h.options.clock = () => time.now
  const seatNow = () => h.x.d.seats().find(s => s.id === h.options.seatOf(id))
  h.options.chatOf = sid => sid !== id ? null : {live:() => { const s = seatNow(); return !!s && s.hookState !== 'ended' && h.x.states.get(s.id).alive !== false },
    async reopen(how) { w.opened.push(how); if (w.fail) throw Error('no'); h.x.add('c'); h.names.delete('a'); h.names.set('c',id); h.j.sync() }}
  h.open(); f.start()
  const hook = async (name,at,fields = {}) => { h.x.put(name,{transcript_path:f.path,...fields},'a',at); time.now = Math.max(time.now,at); await h.x.tick(); h.j.sync() }
  const page = () => h.j.history({sessionId:id,direction:'tail'}).page
  let told; t.after(h.j.subscribeStatus(null,e => { for (const s of e.sessions ?? [e.session]) if (s?.sessionId === id) told = s }))
  await hook('SessionStart',1000,{source:'startup'})
  let n = 0
  return Object.assign(w,{h,f,time,hook,page,rows:() => page().items,row:() => page().items.findLast(r => r.body.seatStop),status:() => told,
    async turn(failure,{written = true} = {}) {
      const pid = 'p'+ ++n, at = time.now+1000
      await hook('UserPromptSubmit',at,{prompt_id:pid,prompt:'go '+n}); f.user(at-10,pid,'go '+n)
      if (failure && written) f.fail(at+90,failure.text,failure.line)
      await hook(failure ? 'StopFailure' : 'Stop',at+100,{prompt_id:pid,...(failure ? failure.hook : {last_assistant_message:'done'})})
      if (failure && !written) { time.now += 2000; h.j.sync() }
      if (!failure) { f.say(at+90,'done'); h.j.sync() }
    },
    async say(op,seat = 'a') {
      const sent = await h.j.send(sendRequest(id,op,page().fence,op)); Object.assign(h.x.states.get(seat),{idle:true,status:'idle'})
      time.now += 5000; await h.x.tick(); h.j.sync()
      return [sent.ok,h.x.rows(seat).find(r => r.body === op)?.status]
    }})
}
const sound = w => { for (const r of w.rows()) assert.ok(schema.AgentJournalRenderItemSchema.safeParse(r).success && schema.isAdmissibleAgentJournalItemBody(r.body),JSON.stringify(r.body)) }

test('三種情況各自的文字與狀態；額度用完不算等你，也不算出錯',async t => {
  const w = await chat(t)
  await w.turn(failures.usage); let {body} = w.row()
  assert.deepEqual(body.seatStop,{kind:'usage',reason:failures.usage.text,resetsAt:RESETS*1000,held:true}); assert.match(body.text,/^額度用完了/)
  assert.deepEqual([w.status().status,w.status().usageLimitStop,w.status().turnOutcome],['idle',{resetsAt:RESETS*1000},undefined])
  for (const [name,kind,words] of [['idle','timeout',/逾時/],['dropped','error',/出錯/]]) {
    await w.h.j.takeAgain({sessionId:id,itemId:w.row().itemId}); await w.turn(failures[name]); ({body} = w.row())
    assert.deepEqual(body.seatStop,{kind,reason:failures[name].text,held:true}); assert.match(body.text,words)
    assert.deepEqual([w.status().status,w.status().usageLimitStop,w.status().turnOutcome],['idle',undefined,'failure'])
  }
  sound(w)
})

test('對話檔沒寫那一行：等兩秒後照 hook 說的顯示，額度沒有重置時間就說沒有；CLI 沒說原因就照寫',async t => {
  const w = await chat(t)
  await w.turn(failures.usage,{written:false})
  assert.deepEqual(w.row().body.seatStop,{kind:'usage',reason:failures.usage.text,held:true}); assert.deepEqual(w.status().usageLimitStop,{resetsAt:null})
  await w.h.j.takeAgain({sessionId:id,itemId:w.row().itemId})
  await w.turn({hook:{}},{written:false})
  assert.deepEqual(w.row().body.seatStop,{kind:'other',held:true}); assert.match(w.row().body.text,/CLI 沒說原因/); sound(w)
})

test('重新收話，CLI 還在：不送任何字，按第二次沒有事，下一句送得出去',async t => {
  const w = await chat(t); await w.turn(failures.usage)
  const {itemId} = w.row(), press = () => w.h.j.takeAgain({sessionId:id,itemId})
  assert.equal(w.h.x.seat().fault,'stop_failure')
  assert.deepEqual([await press(),await press()],[{ok:true},{ok:true}])
  assert.deepEqual([w.h.x.seat().fault,w.h.x.sent.length,w.h.x.rows().length,w.opened],[null,0,0,[]])
  assert.equal(w.row().body.seatStop.held,undefined); assert.equal(w.row().body.seatStop.kind,'usage','這一列的話還在')
  await w.h.x.tick(); w.h.j.sync(); assert.deepEqual([w.status().status,w.status().usageLimitStop],['idle',undefined])
  assert.deepEqual(await w.say('next'),[true,'sent']); assert.equal(w.h.x.sent.length,1)
  assert.equal((await w.h.j.takeAgain({sessionId:id,itemId:'nothing'})).ok,false)
})

test('重新收話，CLI 不在：重開一次並接在原地，下一句送到新的那個；開不起來就照實說，按鈕還在',async t => {
  const w = await chat(t); await w.turn(failures.dropped); await w.hook('SessionEnd',w.time.now+10,{reason:'other'})
  const press = () => w.h.j.takeAgain({sessionId:id,itemId:w.row().itemId})
  w.fail = true; assert.equal((await press()).refusal.code,'agent_session_owner_restart_failed'); assert.equal(w.row().body.seatStop.held,true)
  w.fail = false; assert.deepEqual(await press(),{ok:true}); assert.equal(w.opened.length,2)
  assert.equal(w.row().body.seatStop.held,undefined); assert.deepEqual(w.h.x.rows('c'),[])
  w.h.x.put('SessionStart',{source:'resume'},'c',w.time.now+10); await w.h.x.tick()
  assert.deepEqual(await w.say('next','c'),[true,'sent'])
})

test('不按也行：再說一句，或在終端裡說，按鈕就收掉；正常結束的回合沒有這一列',async t => {
  const w = await chat(t); await w.turn(); assert.equal(w.row(),undefined); assert.equal(w.status().turnOutcome,undefined)
  assert.equal(w.rows().findLast(r => r.body.kind === 'turn').body.outcome,undefined)
  await w.turn(failures.idle); assert.deepEqual(await w.say('more'),[true,'sent']); assert.equal(w.row().body.seatStop.held,undefined)
  const x = await chat(t); await x.turn(failures.usage); await x.hook('UserPromptSubmit',x.time.now+10,{prompt_id:'own',prompt:'typed'})
  assert.equal(x.row().body.seatStop.held,undefined); assert.deepEqual([x.status().status,x.status().usageLimitStop],['working',undefined])
})

test('主機重開後，停住的席位仍說得出為什麼，按鈕仍有用',async t => {
  const w = await chat(t); await w.turn(failures.usage)
  w.h.j.close(); w.h.open(); assert.equal(w.row().body.seatStop.held,true)
  assert.deepEqual(await w.h.j.takeAgain({sessionId:id,itemId:w.row().itemId}),{ok:true}); assert.equal(w.row().body.seatStop.held,undefined)
})

test('終端後端與視窗一起重開、沒有人按過「重新收話」：換了席位仍是失敗，按鈕還在；按了或再說一句才收掉',async t => {
  const reopened = async () => {
    const w = await chat(t); await w.turn(failures.idle); await w.hook('SessionEnd',w.time.now+10,{reason:'other'})
    w.h.j.close(); w.h.x.add('c'); w.h.names.delete('a'); w.h.names.set('c',id); w.h.open()
    w.h.x.put('SessionStart',{source:'resume'},'c',w.time.now+20); await w.h.x.tick(); w.h.j.sync()
    assert.deepEqual([w.row().body.seatStop.kind,w.row().body.seatStop.held,w.h.j.stopOf('c')],['timeout',true,{kind:'timeout'}])
    return w
  }
  const w = await reopened(); let told
  t.after(w.h.j.subscribeStatus(null,e => { for (const s of e.sessions ?? [e.session]) if (s?.sessionId === id) told = s }))
  assert.deepEqual([told.status,told.turnOutcome],['idle','failure'])
  assert.deepEqual(await w.h.j.takeAgain({sessionId:id,itemId:w.row().itemId}),{ok:true})
  assert.deepEqual([w.row().body.seatStop.held,w.h.j.stopOf('c'),told.turnOutcome,w.opened],[undefined,null,undefined,[]])
  const x = await reopened(); assert.deepEqual(await x.say('more','c'),[true,'sent']); assert.equal(x.row().body.seatStop.held,true,'typed is not yet received')
  x.h.x.put('UserPromptSubmit',{prompt_id:'n',prompt:'more'},'c',x.time.now+10); await x.h.x.tick(); x.h.j.sync()
  assert.deepEqual([x.row().body.seatStop.held,x.h.j.stopOf('c')],[undefined,null])
})
