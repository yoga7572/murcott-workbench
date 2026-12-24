import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { journalSchemas } from '../core/session/lib/session-lib.generated.mjs'
import { harness,sendRequest } from './session-fixtures/harness.mjs'

test('事件游標與訊息同交易，停機補寫不重排、重讀不重複',async t => {
  const h = harness(t)
  await h.hook('SessionStart')
  await h.hook('UserPromptSubmit',{prompt_id:'p',prompt:'\n<pasted_content id="r">\n一\n二\n</pasted_content id="r">\n'})
  h.j.close()
  await h.hook('Stop',{prompt_id:'p',last_assistant_message:'收到'})
  h.open(); h.j.sync(); h.j.sync()
  const read = new DatabaseSync(h.db,{readOnly:true})
  try {
    const rows = read.prepare('SELECT value FROM entries ORDER BY pos').all().map(r => JSON.parse(r.value))
    assert.deepEqual(rows.map(r => r.body.kind),['message','turn','message'])
    assert.equal(rows[0].body.blocks[0].text,'一\n二')
    assert.equal(rows[1].body.state,'completed'); assert.equal(rows[1].revision,2)
    assert.equal(rows[2].body.blocks[0].text,'收到')
    for (const row of rows) {
      assert.ok(journalSchemas.AgentJournalRenderItemSchema.safeParse(row).success)
      assert.ok(journalSchemas.isAdmissibleAgentJournalItemBody(row.body))
    }
  } finally { read.close() }
})

test('分頁與斷線游標保留舊列修訂，壞游標重設、訂閱可取消',async t => {
  const h = harness(t), id = 'session-a', frames = []
  const off = h.j.subscribe({sessionId:id},f => frames.push(f))
  const first = frames[0]
  assert.equal(first.type,'snapshot'); assert.ok(first.fence > 0)
  await h.hook('SessionStart')
  await h.hook('UserPromptSubmit',{prompt_id:'p',prompt:'hi'})
  const tail = h.j.history({sessionId:id,direction:'tail',limit:1}).page
  assert.equal(tail.items[0].body.kind,'turn'); assert.equal(tail.hasOlder,true)
  const older = h.j.history({sessionId:id,direction:'before',cursor:tail.window.oldest}).page
  assert.equal(older.items[0].body.role,'user')
  off(); const n = frames.length
  await h.hook('Stop',{prompt_id:'p',last_assistant_message:'hi back'})
  assert.equal(frames.length,n)
  const resume = []; h.j.subscribe({sessionId:id,cursor:tail.liveCursor},e => resume.push(e))()
  assert.equal(resume[0].type,'batch'); assert.deepEqual(resume[0].batch.items.map(x => x.body.kind),['turn','message'])
  const after = h.j.history({sessionId:id,direction:'after',cursor:tail.liveCursor}).page
  assert.deepEqual(after.items,resume[0].batch.items)
  for (const [cursor,why] of [[{epoch:'wrong',sequence:0},'epoch_changed'],[{...after.liveCursor,sequence:999},'cursor_ahead']]) {
    h.j.subscribe({sessionId:id,cursor},e => assert.equal(e.reset,why))()
    assert.equal(h.j.history({sessionId:id,cursor,direction:'after'}).reset,why)
  }
  assert.throws(() => h.j.history({sessionId:'missing',direction:'tail'}),{code:'agent_session_ownership_unknown'})
})

test('狀態訂閱只送有身份的會話，變更、解除映射與取消皆可觀測',async t => {
  const h = harness(t), seen = []
  const stop = h.j.subscribeStatus(null,e => seen.push(e))
  assert.equal(seen[0].sessions[0].workspaceId,'workspace-1')
  await h.hook('SessionStart')
  await h.hook('UserPromptSubmit',{prompt_id:'p',prompt:'test'})
  assert.equal(seen.at(-1).session.status,'working')
  await h.hook('PermissionRequest',{prompt_id:'p',tool_name:'Inspect',tool_input:{x:1}})
  assert.equal(seen.at(-1).session.status,'attention')
  h.names.delete('a'); h.j.sync()
  assert.deepEqual(seen.at(-1),{type:'removed',sessionIds:['session-a']})
  stop(); const before = seen.length
  h.names.set('a','session-a'); h.j.sync(); assert.equal(seen.length,before)
  h.j.close(); h.options.describeSession = () => null; h.open()
  h.j.subscribeStatus(null,e => assert.deepEqual(e.sessions,[]))()
})

test('同一操作只入列一次，重啟仍還原第一次回條；過期畫面不得新送',async t => {
  const h = harness(t), id = 'session-a'
  await h.hook('SessionStart')
  const fence = h.j.history({sessionId:id,direction:'tail'}).page.fence
  const p = sendRequest(id,'operation-1',fence,'一二三')
  const result = h.j.send(p)
  assert.equal(result.ok,true); assert.equal(result.value.submission.dispatchState,'pending')
  assert.deepEqual(h.j.send(p),{...result,replayed:true})
  assert.equal(h.j.send(sendRequest(id,'operation-1',fence,'不同')).refusal.code,'agent_session_operation_conflict')
  await h.x.tick()
  const receipts = () => h.j.history({sessionId:id,direction:'tail'}).page.submissions
  assert.equal(receipts()[0].dispatchState,'pending','typed is not received'); assert.equal(receipts()[0].handedOverAt,100)
  await h.hook('UserPromptSubmit',{prompt:'一二三',prompt_id:'p1'}); assert.equal(receipts()[0].dispatchState,'accepted')
  h.j.close(); h.open()
  assert.deepEqual(h.j.send(p),{...result,replayed:true})
  assert.equal(h.j.send(sendRequest(id,'new',fence,'過期')).refusal.code,'agent_session_checkpoint_stale')
  assert.equal(h.x.rows().length,1); assert.equal(h.x.sent.length,1)
})

test('拒絕換 CLI、結束席位及無法交付的欄位',async t => {
  const h = harness(t), id = 'session-a'
  await h.hook('SessionStart')
  const fence = h.j.history({sessionId:id,direction:'tail'}).page.fence
  for (const name of ['setTargetSelection']) {
    const r = h.j.refuse(name)
    assert.equal(r.ok,false); assert.equal(r.refusal.code,'structured_agent_session_unsupported'); assert.match(r.refusal.message,/終端分頁/)
  }
  assert.equal(h.j.send(sendRequest(id,'opt',fence,'hi',{options:{model:'x'}})).refusal.code,'structured_agent_session_unsupported')
  assert.equal(h.j.send(sendRequest(id,'ctrl',fence,'hi\rno')).refusal.code,'agent_session_operation_invalid')
  assert.equal(h.j.send(sendRequest('absent-id','absent',fence,'hi')).refusal.code,'agent_session_ownership_unknown')
  await h.hook('SessionEnd')
  assert.equal(h.j.send(sendRequest(id,'gone',fence,'hi')).refusal.code,'agent_session_ownership_unknown')
  assert.equal(h.x.rows().length,0); assert.equal(h.x.sent.length,0)
})
