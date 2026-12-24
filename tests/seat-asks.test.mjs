import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { fixture } from './seat-fixtures/driver.mjs'
import { answersFor, questionsOf, replyText, sessionRules } from '../core/seat/asks.mjs'

const decision = text => JSON.parse(text).hookSpecificOutput.decision
const rule = { type:'addRules', rules:[{ toolName:'Bash', ruleContent:'node x' }], behavior:'allow', destination:'localSettings' }
async function busy(t) {
  const x = fixture(t)
  x.put('SessionStart'); x.enqueue('做事'); await x.tick()
  x.put('UserPromptSubmit', { prompt:'做事', prompt_id:'p' }); await x.tick()
  Object.assign(x.states.get('a'), { idle:false, status:'working' })
  return x
}
const ask = (x, fields = {}) => {
  const id = randomUUID()
  x.put('PermissionRequest', { _ask:id, prompt_id:'p', tool_name:'Bash', tool_input:{ command:'touch a' }, permission_suggestions:[], ...fields })
  return id
}
const idle = x => Object.assign(x.states.get('a'), { idle:true, status:'idle' })

test('允許與拒絕寫成 CLI 認得的決定；席位在答完那一刻回到忙碌；一張卡只收一個答案', async t => {
  const x = await busy(t), one = ask(x); await x.tick()
  assert.equal(x.seat().state, 'permission'); assert.equal(x.told(one), null)
  assert.deepEqual(x.d.answer(one, { kind:'allow' }), { ok:true })
  assert.deepEqual(decision(x.told(one)), { behavior:'allow' }); assert.equal(x.seat().state, 'busy'); assert.equal(x.seat().permission, null)
  assert.deepEqual(x.d.answer(one, { kind:'deny' }), { ok:false, why:'over' }); assert.deepEqual(decision(x.told(one)), { behavior:'allow' })
  const two = ask(x); await x.tick(); x.d.answer(two, { kind:'deny', feedback:' 改用 ls ' })
  assert.deepEqual(decision(x.told(two)), { behavior:'deny', message:'The user denied this action and said:\n改用 ls' })
  const three = ask(x); await x.tick(); x.d.answer(three, { kind:'deny' })
  assert.deepEqual(decision(x.told(three)), { behavior:'deny', message:'User denied this action.' })
})
test('本次會話都允許：只回傳加規則，且只在本次會話；切換許可模式與加資料夾的建議不回傳', async t => {
  assert.deepEqual(sessionRules([{ type:'setMode', mode:'acceptEdits', destination:'session' }, { type:'addDirectories', directories:['/'] },
    { ...rule, behavior:'deny' }, rule, null]), [{ ...rule, destination:'session' }])
  assert.deepEqual(sessionRules(undefined), [])
  const x = await busy(t), id = ask(x, { permission_suggestions:[{ type:'setMode', mode:'acceptEdits' }, rule] }), bare = ask(x, { agent_id:'c' })
  await x.tick(); assert.deepEqual(x.d.answer(bare, { kind:'allowForSession' }), { ok:false, why:'unfit' })
  assert.deepEqual(x.d.answer(id, { kind:'allowForSession' }), { ok:true })
  assert.deepEqual(decision(x.told(id)), { behavior:'allow', updatedPermissions:[{ ...rule, destination:'session' }] })
})
test('兩個子代理同時要許可：各答各的，主代理的 Stop 不會把它們收掉，全答完才回閒置並繼續佇列', async t => {
  const x = await busy(t)
  for (const agent_id of ['m', 'n']) x.put('SubagentStart', { agent_id, agent_type:'helper', prompt_id:'p' })
  const m = ask(x, { agent_id:'m' }), n = ask(x, { agent_id:'n', tool_input:{ command:'touch b' } })
  x.enqueue('下一句'); x.put('Stop', { prompt_id:'p' }); idle(x); await x.tick(); await x.tick()
  assert.equal(x.seat().state, 'permission'); assert.deepEqual(x.d.asks('a').map(a => a.id), [m, n]); assert.equal(x.sent.length, 1)
  x.d.answer(n, { kind:'allow' }); assert.equal(x.told(m), null); assert.equal(x.seat().state, 'permission')
  x.d.answer(m, { kind:'deny' }); assert.equal(x.seat().hookState, 'idle')
  for (const agent_id of ['m', 'n']) x.put('SubagentStop', { agent_id, prompt_id:'p' })
  x.put('Notification', { notification_type:'permission_prompt', prompt_id:'p' }); await x.tick()
  assert.notEqual(x.seat().state, 'permission'); x.elapse(5000); await x.tick(); await x.tick(); assert.equal(x.sent.at(-1).text, '下一句')
})
test('本人先在終端答了：畫面上的詢問消失或工具已跑完，卡片就收掉，等著的 hook 也放走', async t => {
  const x = await busy(t), term = x.states.get('a'), id = ask(x)
  await x.tick(); await x.tick(); assert.equal(x.seat().state, 'permission', 'the CLI has not drawn its question yet')
  term.status = 'blocked'; await x.tick(); term.status = 'working'; await x.tick()
  assert.equal(x.seat().state, 'busy'); assert.equal(x.told(id), ''); assert.equal(x.d.ask(id).outcome.kind, 'terminal')
  const fast = ask(x); x.put('PostToolUse', { tool_name:'Bash', tool_input:{ command:'touch a' }, prompt_id:'p' }); await x.tick()
  assert.equal(x.d.asks('a').length, 0); assert.equal(x.told(fast), '')
})
test('改到終端回答：只把 hook 放走，席位仍在等本人；終端答完才算', async t => {
  const x = await busy(t), term = x.states.get('a'), id = ask(x); await x.tick()
  assert.deepEqual(x.d.answer(id, { kind:'terminal' }), { ok:true }); assert.equal(x.told(id), ''); assert.equal(x.seat().state, 'permission')
  assert.deepEqual(x.d.answer(id, { kind:'allow' }), { ok:false, why:'terminal' }); await x.tick(); assert.equal(x.seat().state, 'permission')
  term.status = 'blocked'; await x.tick(); term.status = 'working'; await x.tick(); assert.equal(x.seat().state, 'busy')
})
test('不是這個席位現在的事也不讓 CLI 空等：舊會話、對不上的提問、沒有的席位都立刻放走', async t => {
  const x = await busy(t), old = ask(x, { session_id:'old' }), other = ask(x, { prompt_id:'q' }), nobody = randomUUID()
  x.put('PermissionRequest', { _ask:nobody }, 'nobody'); await x.tick()
  for (const id of [old, other, nobody]) assert.equal(x.told(id), '')
  assert.equal(x.seat().state, 'busy')
})
test('重啟後舊的 hook 已走，卡片不再收答案；滿一小時也一樣', async t => {
  const x = await busy(t), id = ask(x); await x.tick(); x.restart(); await x.tick()
  assert.equal(x.seat().state, 'permission'); assert.deepEqual(x.d.answer(id, { kind:'allow' }), { ok:false, why:'terminal' }); assert.equal(x.told(id), null)
  const late = ask(x); await x.tick(); x.elapse(3_590_000); await x.tick(); assert.equal(x.d.ask(late).waiting, 0)
})
test('停止：等許可時拒絕並中斷；工作中按終端的停止鍵；沒有東西在跑就說沒有', async t => {
  const x = await busy(t), id = ask(x); x.enqueue('下一句'); await x.tick()
  assert.deepEqual(await x.d.stop('a'), { outcome:'stopped' }); assert.deepEqual(x.stops, [])
  assert.equal(decision(x.told(id)).interrupt, true); assert.equal(decision(x.told(id)).behavior, 'deny')
  x.put('Interrupt', { prompt_id:'p', source:'system', reason:'permission_denied' }); idle(x); await x.tick()
  assert.deepEqual(x.rows().map(r => [r.status, r.reason]), [['failed','interrupted'],['sent',null]])
  x.put('UserPromptSubmit', { prompt:'下一句', prompt_id:'q' }); await x.tick()
  assert.deepEqual(await x.d.stop('a'), { outcome:'stopped' }); assert.deepEqual(x.stops, ['a'])
  x.put('Interrupt', { prompt_id:'q', source:'user', reason:'stop' }); idle(x); await x.tick()
  assert.equal(x.seat().state, 'idle'); assert.equal(x.seat().fault, null)
  assert.deepEqual(await x.d.stop('a'), { outcome:'nothing' }); assert.equal(x.stops.length, 1)
})
test('終端按 Esc：席位回閒置、佇列繼續；晚到的 Interrupt 不動下一個回合', async t => {
  const x = await busy(t); x.enqueue('二'); x.put('Interrupt', { prompt_id:'p' }); idle(x); await x.tick()
  assert.equal(x.rows()[1].status, 'sent'); x.put('UserPromptSubmit', { prompt:'二', prompt_id:'q' })
  x.put('Interrupt', { prompt_id:'p' }); await x.tick(); assert.equal(x.seat().state, 'busy'); assert.equal(x.rows()[1].status, 'sent')
  x.put('Stop', { prompt_id:'q', last_assistant_message:'好' }); x.put('Interrupt', { prompt_id:'q' }); await x.tick()
  assert.equal(x.rows()[1].status, 'answered'); assert.equal(x.seat().hookState, 'idle')
})
test('按了停止鍵、CLI 卻沒有回報中斷：終端確實閒置幾秒後照樣收尾', async t => {
  const x = await busy(t); await x.d.stop('a'); idle(x); await x.tick(); assert.equal(x.rows()[0].status, 'sent')
  x.elapse(3000); await x.tick(); await x.tick(); assert.equal(x.rows()[0].status, 'failed'); assert.equal(x.seat().state, 'idle')
})
test('回合因錯誤結束後，本人再說一句席位就繼續；說不準的狀況仍須先按繼續', async t => {
  const x = await busy(t); x.put('StopFailure', { prompt_id:'p', error:'rate_limit' }); idle(x); await x.tick()
  assert.equal(x.seat().fault, 'stop_failure'); x.enqueue('再試'); await x.tick(); assert.equal(x.rows()[1].status, 'sent')
  x.elapse(200); await x.tick(); assert.equal(x.seat().fault, 'event_timeout')
  x.enqueue('三'); await x.tick(); assert.equal(x.rows()[2].status, 'queued')
  x.d.resume('a'); idle(x); x.put('Stop', { prompt_id:'z' }); await x.tick(); assert.ok(x.seat().fault === null)
})
test('/clear、/compact、/cost 不會讓席位卡住；開著面板的指令停下來等本人關掉', async t => {
  const x = fixture(t); x.put('SessionStart'); x.enqueue('/clear'); x.enqueue('/compact'); x.enqueue('/cost'); x.enqueue('/help'); x.enqueue('後面')
  await x.tick(); x.put('SessionEnd', { reason:'clear' }); await x.tick(); assert.notEqual(x.seat().state, 'ended')
  x.put('SessionStart', { session_id:'two', source:'clear' }); idle(x); await x.tick()
  assert.deepEqual(x.rows().map(r => r.status), ['answered','sent','queued','queued','queued'])
  x.put('SubagentStop', { session_id:'two' }); x.put('SessionStart', { session_id:'two', source:'compact' }); idle(x); await x.tick()
  assert.equal(x.rows()[2].status, 'sent')
  const send = x.terminal.send
  x.terminal.send = async (...a) => ({ ...await send(...a), started:false })
  idle(x); x.elapse(3000); await x.tick(); await x.tick(); assert.equal(x.rows()[2].status, 'answered'); assert.equal(x.rows()[3].status, 'sent')
  idle(x); x.elapse(3000); await x.tick(); assert.equal(x.seat().fault, 'panel_open'); await x.tick(); assert.equal(x.rows()[4].status, 'queued')
  x.d.resume('a'); await x.tick(); assert.equal(x.rows()[4].status, 'sent')
})
test('提問的答案照題目原文回填；跳過的題不寫，全空、選項不對、重複都不收', () => {
  const input = { questions:[{ question:'哪個？', header:'選', options:[{ label:'甲', description:'一' }, { label:'乙' }] },
    { question:'哪些？', multiSelect:true, options:[{ label:'丙' }, { label:'丁' }] }] }
  assert.deepEqual(questionsOf(input)[0].options[0], { id:'q1:choice-1', label:'甲', description:'一' })
  const a = (questionId, optionIds, other) => ({ questionId, optionIds, ...(other ? { other } : {}) })
  assert.deepEqual(answersFor(input, [a('q1',['q1:choice-2']), a('q2',['q2:choice-1','q2:choice-2'],'戊')]), { '哪個？':'乙', '哪些？':['丙','丁','戊'] })
  assert.deepEqual(answersFor(input, [a('q1',[],'自己寫'), a('q2',[])]), { '哪個？':'自己寫' })
  for (const bad of [[a('q1',[])], [a('q1',['q2:choice-1'])], [a('q9',['x'])], [a('q1',['q1:choice-1','q1:choice-2'])], [a('q1',['q1:choice-1']), a('q1',['q1:choice-1'])]])
    assert.equal(answersFor(input, bad), null)
  assert.equal(questionsOf({ questions:[] }), null); assert.equal(questionsOf({ questions:[{ question:'x', options:[{}] }] }), null)
  const said = JSON.parse(replyText({ kind:'question', input }, { kind:'answers', answers:{ '哪個？':'乙' } })).hookSpecificOutput.decision
  assert.deepEqual(said, { behavior:'allow', updatedInput:{ ...input, answers:{ '哪個？':'乙' } } })
  assert.equal(replyText({ kind:'question', input }, { kind:'allow' }), null)
})
