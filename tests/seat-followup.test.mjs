import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './seat-fixtures/driver.mjs'
import { replay } from './seat-fixtures/replay.mjs'

const notice = '<task-notification>done'
async function answered(x) {
  x.put('SessionStart'); x.enqueue('first'); await x.tick()
  x.put('UserPromptSubmit', { prompt:'first', prompt_id:'p' })
  x.put('Stop', { prompt_id:'p', last_assistant_message:'one' }); await x.tick()
}
async function turn(x, prompt_id, prompt, text) {
  x.put('UserPromptSubmit', { prompt_id, prompt })
  x.put('Stop', { prompt_id, last_assistant_message:text }); await x.tick()
}
test('連續延續逐筆通知同一句；本人插話後不挪用其後回覆', async t => {
  const x = fixture(t); await answered(x)
  const updates = []; x.d.subscribe(e => { if (e.type === 'outbox') updates.push(e.id) })
  await turn(x, 'n1', notice, 'two'); x.elapse(7); await turn(x, 'n2', notice, 'three')
  x.put('Stop',{ prompt_id:'n1' }); await x.tick()
  assert.deepEqual(x.rows()[0].followUps, [{at:100,text:'two'},{at:107,text:'three'}])
  assert.deepEqual(updates, [x.rows()[0].id, x.rows()[0].id])
  await turn(x,'owner','hello','four'); await turn(x,'n3',notice,'five')
  assert.equal(x.rows()[0].reply, 'one'); assert.equal(x.rows()[0].followUps.length, 2)
})
test('重啟後不續接舊歸屬；下一句的補充只接回新句', async t => {
  const x = fixture(t); await answered(x); x.restart()
  await turn(x,'orphan',notice,'lost'); assert.deepEqual(x.rows()[0].followUps, [])
  Object.assign(x.states.get('a'),{ idle:true,status:'idle' })
  x.enqueue('next'); await x.tick(); await turn(x,'p2','next','next reply')
  await turn(x,'n2',notice,'next extra')
  assert.deepEqual(x.rows().map(r => r.followUps), [[],[{at:100,text:'next extra'}]])
})

test('子代理已離開也要等；延續跨過原期限仍忙，重新計到邊界才送下一句', async t => {
  const x = fixture(t,true,{ settleMs:70 }), term = x.states.get('a')
  x.put('SessionStart'); x.enqueue('main'); await x.tick()
  x.put('UserPromptSubmit', {prompt:'main', prompt_id:'p'})
  x.put('SubagentStart',{prompt_id:'p',agent_id:'a1'}); x.put('SubagentStop',{agent_id:'a1'})
  x.put('Stop',{prompt_id:'p'}); Object.assign(term,{idle:true,status:'done'}); await x.tick()
  x.enqueue('next'); x.elapse(69); await x.tick(); assert.equal(x.sent.length,1)
  x.put('UserPromptSubmit',{prompt_id:'n',prompt:notice}); await x.tick()
  x.elapse(100); await x.tick(); assert.equal(x.seat().state,'busy'); assert.equal(x.sent.length,1)
  x.put('Stop',{prompt_id:'n'}); await x.tick()
  x.elapse(69); x.restart(); await x.tick(); assert.equal(x.sent.length,1)
  x.elapse(1); await x.tick(); assert.equal(x.sent[1].text,'next')
})

test('實錄：先回「還在執行」，空類型的孤立結束不變更席位，補充與排隊不搶回合', async t => {
  let first, after
  const x = await replay(t,'subagent',({step,s,items,sent,prompt,clock}) => {
    const event = step.row?.event
    if (event?.hook_event_name === 'SubagentStart') {
      assert.deepEqual(s.subagents,[{id:event.agent_id,agentType:'general-purpose',startedAt:clock}])
    }
    if (event?.hook_event_name === 'SubagentStop') {
      assert.equal(s.subagents.length,0)
      if (event.agent_type === '') assert.deepEqual({s,items},after)
    }
    if (step.time === 75378) {
      first = event.last_assistant_message
      assert.match(first,/^子代理還在執行/); assert.equal(items[0].status,'answered')
      assert.equal(items[0].reply,first); assert.deepEqual(items[0].followUps,[])
    }
    if (step.time === 75405) { assert.equal(s.state,'busy'); assert.equal(s.prompt,prompt) }
    if (event?.hook_event_name === 'Stop' && step.time === 77961) {
      after = {s,items}; assert.equal(items[0].reply,first)
      assert.deepEqual(items[0].followUps,[{at:clock,text:'子代理說 ok'}])
      assert.equal(s.lastMessage,'子代理說 ok')
    }
    if (step.time > 75378 && step.time < 80961) {
      assert.equal(sent.length,1); assert.equal(items[1].status,'queued')
    }
    if (step.time === 80961) { assert.equal(sent.length,2); assert.equal(sent[1].text,'下一句') }
  }, [{time:75379, queue:true},{time:80960},{time:80961}])
  assert.equal(x.s.events('s1').length,11)
})
