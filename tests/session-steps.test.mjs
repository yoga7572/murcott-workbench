import test from 'node:test'
import assert from 'node:assert/strict'
import { harness } from './session-fixtures/harness.mjs'
import { batchAdmission, historyState, journalSchemas } from '../core/session/lib/session-lib.generated.mjs'

const param = {sessionId:'session-a',direction:'tail'}
function screen(h) {
  const first = h.j.history(param).page
  let state = historyState.replacePage(first,first.fence)
  function checked(items) {
    for (const row of items) {
      assert.deepEqual(journalSchemas.AgentJournalRenderItemSchema.parse(row),row)
      assert.equal(journalSchemas.isAdmissibleAgentJournalItemBody(row.body),true)
    }
    return items
  }
  checked(state.items)
  const frames = []
  const off = h.j.subscribe({sessionId:param.sessionId,cursor:state.cursor},e => frames.push(e))
  return {off,read() {
    // No history call or explicit sync: this must work on the live notice alone.
    for (const e of frames.splice(0)) {
      assert.equal(e.type,'batch'); assert.ok(batchAdmission.admitsAgentSessionBatch(state,e.batch.cursor))
      const {items} = historyState.mergeLiveItems(state.items,checked(e.batch.items),e.batch.removedItemIds)
      state = {...state,items,cursor:e.batch.cursor,fence:e.fence,working:e.working}
    }
    return state.items
  }}
}
const tool = rows => rows.filter(r => r.body.kind === 'tool-call')
const fields = {tool_use_id:' id:any ',prompt_id:'q',tool_name:'Bash',tool_input:{command:'not executed'}}
async function setup(t) {
  const h = harness(t); await h.hook('SessionStart')
  await h.hook('UserPromptSubmit',{prompt_id:'q',prompt:'hello'})
  return h
}

test('進行中訂閱看見同列完成，不增列，也不因重送開始或結束而加版',async t => {
  const h = await setup(t), ui = screen(h)
  await h.hook('PreToolUse',fields)
  const [a] = tool(ui.read())
  assert.equal(a.body.state,'running'); assert.equal(a.body.callId,fields.tool_use_id)
  assert.deepEqual(a.body.input,fields.tool_input); assert.equal(a.revision,1)
  const end = {...fields,tool_response:{stdout:'out',stderr:'err'},duration_ms:0}
  await h.hook('PostToolUse',end)
  const [b] = tool(ui.read())
  assert.equal(b.itemId,a.itemId); assert.equal(b.sequence,a.sequence); assert.equal(b.revision,2)
  assert.equal(b.body.state,'completed'); assert.equal(b.body.durationMs,0); assert.equal(b.body.output.head,'out\nerr')
  for (const [n,p] of [['PreToolUse',fields],['PostToolUse',end]]) await h.hook(n,p)
  assert.deepEqual(tool(ui.read()),[b]); assert.deepEqual(h.x.sent,[])
})

test('沒有開始也呈現結束；未知回合回退，子代理歸屬在列上，中斷不冒充工具錯誤',async t => {
  const h = await setup(t), ui = screen(h)
  await h.hook('PostToolUseFailure',{...fields,prompt_id:'other',agent_id:'child',error:'interrupted',is_interrupt:true})
  const rows = ui.read(), [r] = tool(rows)
  assert.equal(r.turnScope.turnItemId,rows.find(i => i.body.kind === 'turn').itemId)
  assert.equal(r.agentId,'child'); assert.equal(r.revision,1); assert.equal(r.body.state,'failed')
  assert.equal(r.body.endedAs,'interrupted'); assert.equal(r.body.output.head,'interrupted')
  await h.hook('Stop',{prompt_id:'q'})
  await h.hook('PostToolUse',{...fields,prompt_id:'unmapped',tool_use_id:'  ',tool_name:'Other',tool_response:[3,'x']})
  const last = tool(ui.read()).at(-1); assert.deepEqual(last.turnScope,{kind:'thread'})
  assert.equal(last.body.callId,undefined); assert.equal(last.body.output.head,'[3,"x"]')
})

test('相符的舊 prompt 優先於現行回合；晚到開始不轉圈，後來的真正結果可更正未知',async t => {
  const h = await setup(t), ui = screen(h)
  await h.hook('Stop',{prompt_id:'q'}); await h.hook('UserPromptSubmit',{prompt_id:'new',prompt:'new'})
  await h.hook('PreToolUse',fields)
  const rows = ui.read(), [r] = tool(rows)
  assert.equal(r.turnScope.turnItemId,rows.find(i => i.body.kind === 'turn').itemId)
  assert.equal(r.body.endedAs,'unverifiable')
  await h.hook('PostToolUse',{...fields,tool_response:'ok'})
  const [updated] = tool(ui.read()); assert.equal(updated.revision,2); assert.equal(updated.body.state,'completed')
  assert.equal(updated.sequence,r.sequence); assert.equal(updated.body.endedAs,undefined)
})

test('真機樣本的一句提問、三次工具、最後一句回覆與完成回合都依序進畫面',async t => {
  const {readFileSync} = await import('node:fs'), {createHash} = await import('node:crypto')
  const recorded = readFileSync(new URL('./session-fixtures/tool-events.sample.jsonl',import.meta.url),'utf8')
    .trimEnd().split('\n').map(x => JSON.parse(x))
  const h = harness(t), ui = screen(h)
  await h.hook('SessionStart',{session_id:recorded[0].payload.session_id})
  for (const {name,payload} of recorded) await h.hook(name,payload)
  const rows = ui.read(), [user,turn,...rest] = rows, tools = rest.slice(0,-1), reply = rows.at(-1)
  assert.deepEqual(rows.map(r => r.body.kind),['message','turn','tool-call','tool-call','tool-call','message'])
  assert.equal(user.body.role,'user'); assert.equal(user.body.blocks[0].text,recorded[0].payload.prompt)
  assert.equal(reply.body.role,'assistant'); assert.equal(reply.body.blocks[0].text,'done')
  assert.equal(turn.body.state,'completed'); assert.equal(turn.body.userItemId,user.itemId)
  const ends = recorded.filter(e => e.name.startsWith('Post')).map(e => e.payload)
  const expected = [ends[0].tool_response.stdout,ends[1].tool_response.file.content,ends[2].error]
  assert.deepEqual(tools.map(r => r.body.name),['Bash','Read','Bash'])
  assert.deepEqual(tools.map(r => r.body.state),['completed','completed','failed'])
  assert.deepEqual(tools.map(r => r.body.callId),ends.map(e => e.tool_use_id))
  assert.deepEqual(tools.map(r => r.body.input),ends.map(e => e.tool_input))
  assert.deepEqual(tools.map(r => r.body.output),expected.map(head => ({head,byteLength:Buffer.byteLength(head),
    truncated:false,digest:createHash('sha256').update(head).digest('hex')})))
  for (const r of tools) {
    assert.equal(r.revision,2); assert.deepEqual(r.turnScope,{kind:'turn',turnItemId:turn.itemId})
    assert.ok(user.sequence < r.sequence && r.sequence < reply.sequence)
  }
  assert.ok(tools[0].sequence < tools[1].sequence && tools[1].sequence < tools[2].sequence)
  assert.deepEqual(h.j.history(param).page.items,rows); assert.deepEqual(h.x.sent,[])
})

for (const end of ['CLI 關閉','終端消失','席位替換','CLI 工作階段替換','Stop','StopFailure']) {
  test('工具進行中遇到'+end+'：工具結果仍不明',async t => {
    const h = await setup(t), ui = screen(h)
    await h.hook('PreToolUse',fields); const [running] = tool(ui.read())
    if (end === 'CLI 關閉') await h.hook('SessionEnd')
    else if (end === '終端消失') { h.x.states.get('a').alive = false; await h.x.tick() }
    else if (end === '席位替換') {
      h.names.delete('a'); h.names.set('b','session-a'); h.x.add('b'); h.j.sync()
    } else if (end === 'CLI 工作階段替換') await h.hook('SessionStart',{session_id:'new-cli'})
    else await h.hook(end,{prompt_id:'q'})
    const rows = ui.read(), [finished] = tool(rows), turn = rows.find(r => r.body.kind === 'turn')
    assert.equal(finished.body.state,'failed'); assert.equal(finished.body.endedAs,'unverifiable')
    assert.equal(finished.body.output,undefined); assert.equal(finished.sequence,running.sequence)
    assert.equal(finished.revision,running.revision+1)
    assert.equal(turn.body.state,end === 'Stop' ? 'completed' : end === 'StopFailure' ? 'interrupted' : 'unverifiable')
    h.j.sync(); assert.deepEqual(ui.read(),rows)
  })
}

test('一 MiB 輸入與一 MiB 結果只進 SQLite 摘要，畫面能驗且指紋仍指向原文',async t => {
  const h = await setup(t), ui = screen(h), raw = '🍊'.repeat(262144)
  const {createHash} = await import('node:crypto')
  await h.hook('PostToolUse',{...fields,tool_name:'Read',tool_input:{v:raw},tool_response:{file:{content:raw}}})
  const saved = h.x.d.eventsAfter('a').at(-1).payload
  for (const k of ['tool_input','tool_response']) assert.ok(Buffer.byteLength(JSON.stringify(saved[k])) <= 16*1024)
  const [r] = tool(ui.read())
  assert.deepEqual(r.body.input,saved.tool_input); assert.equal(r.shortened,true)
  assert.equal(r.body.output.truncated,true); assert.equal(r.body.output.byteLength,1048576)
  assert.equal(r.body.output.digest,createHash('sha256').update(raw).digest('hex'))
  assert.ok(!JSON.stringify(r).includes(raw)); assert.ok(r.body.output.head.startsWith('🍊'))
})

test('主機和席位資料庫重開再同步：完成、進行中列的序號和版本原樣，之後仍能結案',async t => {
  const h = await setup(t), ui = screen(h)
  await h.hook('PostToolUseFailure',{...fields,error:'err'})
  await h.hook('PreToolUse',{...fields,tool_use_id:'second'})
  const before = ui.read(); assert.deepEqual(tool(before).map(r => r.revision),[1,1])
  ui.off(); h.j.close(); h.x.restart(); h.options.driver = h.x.d; h.open()
  h.j.sync(); h.j.sync()
  const again = screen(h); assert.deepEqual(again.read(),before)
  await h.hook('PostToolUse',{...fields,tool_use_id:'second',tool_response:{stdout:'ok'}})
  const rows = tool(again.read())
  assert.deepEqual(rows.map(r => r.sequence),tool(before).map(r => r.sequence))
  assert.deepEqual(rows.map(r => r.revision),[1,2]); assert.deepEqual(rows.map(r => r.body.state),['failed','completed'])
})

test('原九種事件保持訊息、許可、席位與回合語義；子代理本身不產生工具列',async t => {
  const h = await setup(t), ui = screen(h), facts = h.x.states.get('a')
  for (const [name,data] of [
    ['Notification',{notification_type:'idle_prompt'}],['SubagentStart',{agent_id:'c',agent_type:'test'}],
    ['SubagentStop',{agent_id:'c'}],['PermissionRequest',{tool_name:'Read',tool_input:{}}],
  ]) await h.hook(name,{prompt_id:'q',...data})
  const pending = ui.read().find(r => r.body.kind === 'approval')
  assert.equal(pending.body.resolution.state,'pending'); assert.deepEqual(h.x.seat().subagents,[])
  Object.assign(facts,{status:'working',idle:false}); await h.x.tick()
  await h.hook('Stop',{prompt_id:'q',last_assistant_message:'first'})
  await h.hook('UserPromptSubmit',{prompt_id:'next',prompt:'second'})
  await h.hook('StopFailure',{prompt_id:'next'}); await h.hook('SessionEnd')
  const rows = ui.read(); assert.deepEqual(tool(rows),[])
  assert.deepEqual(rows.filter(r => r.body.kind === 'turn').map(r => r.body.state),['completed','interrupted'])
  assert.equal(rows.find(r => r.itemId === pending.itemId).body.resolution.state,'resolved')
  assert.deepEqual(rows.filter(r => r.body.kind === 'message').map(r => r.body.blocks[0].text),['hello','Ran subagent test','first','second'])
})

test('截過結構的輸出 head 真的是原文前綴；未顯示欄位截了不冒稱標準輸出少字',async t => {
  const h = await setup(t), ui = screen(h), stdout = '😀'.repeat(2400)
  await h.hook('PostToolUse',{...fields,tool_response:{stdout,stderr:'later'}})
  let [r] = tool(ui.read())
  assert.equal(r.body.output.head,'😀'.repeat(1999)); assert.equal(r.body.output.truncated,true)
  assert.equal(r.body.output.byteLength,Buffer.byteLength(stdout+'\nlater'))
  await h.hook('PostToolUse',{...fields,tool_use_id:'other',tool_response:{stdout:'ok',hidden:stdout}})
  r = tool(ui.read()).at(-1); assert.equal(r.body.output.head,'ok'); assert.equal(r.body.output.truncated,false)
  assert.equal(r.shortened,true)
})

test('結束漏了工具名且原結果已截：可沿用開始的名稱，不能替換已做指紋的輸出格式',async t => {
  const h = await setup(t), ui = screen(h), response = {stdout:'a'.repeat(4096)}
  await h.hook('PreToolUse',fields)
  await h.hook('PostToolUse',{tool_use_id:fields.tool_use_id,prompt_id:'q',tool_response:response})
  const [r] = tool(ui.read()), original = JSON.stringify(response)
  assert.equal(r.body.name,'Bash'); assert.equal(r.body.output.truncated,true)
  assert.ok(original.startsWith(r.body.output.head)); assert.ok(r.body.output.head.startsWith('{"stdout":'))
  assert.equal(r.body.output.byteLength,Buffer.byteLength(original))
})
