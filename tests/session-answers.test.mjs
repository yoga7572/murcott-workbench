import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { harness, sendRequest } from './session-fixtures/harness.mjs'
import { journalSchemas as schema, mutation } from '../core/session/lib/session-lib.generated.mjs'

const id = 'session-a', rule = { type:'addRules', rules:[{ toolName:'Bash', ruleContent:'node x' }], behavior:'allow', destination:'localSettings' }
async function chat(t, options = {}) {
  const h = harness(t); let n = 0
  if (Object.keys(options).length) { h.j.close(); Object.assign(h.options, options); h.open() }
  const page = () => h.j.history({ sessionId:id, direction:'tail' }).page
  const w = { ...h, page, rows:() => page().items, card:() => page().items.findLast(r => r.body.resolution),
    press(method, fields, op = 'press-' + ++n, name = method) {
      return h.j[method]({ envelope:{ sessionId:id, clientOperationId:op, expectedRuntimeFence:page().fence,
        payloadFingerprint:mutation.structuredAgentSessionPayloadFingerprint({ method:'agentSession.' + name, sessionId:id, fields }) }, ...fields })
    },
    choose:(row, optionId, more = {}, op) => w.press('respondToApproval', { itemId:row.itemId, expectedRevision:row.revision, optionId, ...more }, op, 'respondTo:approval'),
    answer:(row, answers) => w.press('respondToQuestion', { itemId:row.itemId, expectedRevision:row.revision, answers }, undefined, 'respondTo:question'),
    async ask(fields = {}) {
      const ask = randomUUID()
      await h.hook('PermissionRequest', { _ask:ask, prompt_id:'p', tool_name:'Bash', tool_input:{ command:'touch a' }, permission_suggestions:[], ...fields })
      return ask
    } }
  await h.hook('SessionStart'); await h.hook('UserPromptSubmit', { prompt:'做事', prompt_id:'p', permission_mode:'default' })
  Object.assign(h.x.states.get('a'), { idle:false, status:'working' })
  return Object.defineProperty(w, 'j', { get:() => h.j })
}
const decision = text => JSON.parse(text).hookSpecificOutput.decision
const tested = rows => { for (const r of rows) assert.ok(schema.AgentJournalRenderItemSchema.safeParse(r).success && schema.isAdmissibleAgentJournalItemBody(r.body), JSON.stringify(r.body)) }

test('許可卡：允許、本次都允許、拒絕、附一句話；答完留一列紀錄，重開仍在', async t => {
  const w = await chat(t), first = await w.ask({ permission_suggestions:[rule] }), a = w.card()
  assert.deepEqual(a.body.options.map(o => [o.id, o.label, o.intent]), [['allow','Allow','allow_once'],['allowForSession','Allow for this session','allow_always'],
    ['deny','Deny','reject_once'],['terminal','改到終端回答',undefined]])
  assert.equal(a.body.title, 'Allow Bash?'); assert.equal(a.body.declineFeedback, true); assert.equal(a.body.detail, 'touch a')
  const done = w.choose(a, 'allowForSession', {}, 'one')
  assert.equal(done.ok, true); assert.equal(done.value.itemId, a.itemId); assert.equal(done.value.resolution.selectedOptionId, 'allowForSession')
  assert.equal(done.value.resolution.state, 'resolved'); assert.ok(decision(w.x.told(first)).updatedPermissions)
  const envelopeAgain = w.choose(a, 'allowForSession', {}, 'one'); assert.equal(envelopeAgain.ok, true); assert.equal(envelopeAgain.replayed, true)
  assert.equal(w.choose(a, 'deny').refusal.code, 'agent_session_already_resolved')
  const second = await w.ask(), b = w.card()
  assert.deepEqual(b.body.options.map(o => o.id), ['allow','deny','terminal'], '沒有可記住的規則就不給這顆按鈕')
  assert.equal(w.choose(b, 'allowForSession').ok, false); assert.equal(w.choose({ ...b, revision:9 }, 'allow').refusal.code, 'agent_session_item_revision_stale')
  assert.equal(w.choose(b, 'deny', { feedback:'改用 ls' }).value.resolution.feedback, '改用 ls'); assert.match(decision(w.x.told(second)).message, /改用 ls/)
  tested(w.rows()); const before = w.rows(); w.j.close(); w.open(); assert.deepEqual(w.rows(), before)
})
test('兩張卡同時等：各自回答，後答的不受影響；子代理的請求說得出是誰', async t => {
  const w = await chat(t); await w.hook('SubagentStart', { agent_id:'m', agent_type:'查資料', prompt_id:'p' })
  const one = await w.ask({ agent_id:'m', agent_type:'查資料' }), two = await w.ask({ agent_id:'n', tool_input:{ command:'touch b' } })
  const cards = w.rows().filter(r => r.body.kind === 'approval' && r.body.resolution.state === 'pending'); assert.equal(cards.length, 2)
  assert.match(cards[0].body.description, /查資料/)
  w.choose(cards[1], 'allow'); assert.equal(w.x.told(one), null); assert.ok(w.x.told(two))
  assert.equal(w.rows().find(r => r.itemId === cards[0].itemId).body.resolution.state, 'pending'); w.choose(cards[0], 'deny'); assert.ok(w.x.told(one))
})
test('很長的指令整段在卡片上；再長就每段標明少了多少字，不裝作完整', async t => {
  const w = await chat(t), long = 'echo ' + '長'.repeat(9000); await w.ask({ tool_input:{ command:long } })
  assert.equal(w.card().body.detail, long); assert.equal(w.card().body.description, undefined)
  await w.ask({ tool_input:{ command:'x'.repeat(200_000), description:'短' } }); const { body } = w.card()
  assert.match(body.detail, /後面還有 \d+ 字/); assert.match(body.description, /^短$/m); assert.match(body.description, /少顯示 \d+ 字/)
})
test('改檔案的卡收合時就說出檔名、原本與改成；截掉的說少了多少，全部取代不藏起來', async t => {
  const w = await chat(t), folded = async (tool_name, tool_input) => { await w.ask({ tool_name, tool_input }); return w.card().body.preview }
  assert.deepEqual(await folded('Edit', { file_path:'/w/note.txt', old_string:'第 3 行\n  第 4 行', new_string:'改過', replace_all:false }),
    ['note.txt（在 /w）','原本：第 3 行 ↵ 第 4 行','改成：改過'])
  assert.deepEqual(await folded('Edit', { file_path:'/w/note.txt', old_string:'甲'.repeat(75), new_string:'', replace_all:true }),
    ['note.txt（在 /w）','原本：'+'甲'.repeat(60)+'…（後面還有 15 字）','改成：（空）','全部取代：是'])
  assert.match(w.card().body.detail, /^\/w\/note\.txt\n原本：甲{75}\n改成：（空）\n全部取代：是$/)
  assert.deepEqual(await folded('Write', { file_path:'/w/a.txt', content:'一\n二' }), ['a.txt（在 /w）','內容：一 ↵ 二'])
  assert.deepEqual((await folded('MultiEdit', { file_path:'/a', edits:Array(5).fill({ old_string:'x', new_string:'y' }) })).slice(-2), ['改成：y','後面還有 2 處改動'])
  assert.deepEqual((await folded('Edit', { file_path:'/a', old_string:'x', new_string:'y', later:1 })).at(-1), '另有 1 項要展開才看得到')
  assert.equal(await folded('Bash', { command:'ls' }), undefined); assert.equal(await folded('Edit', { old_string:'x' }), undefined)
  for (const r of w.rows()) if (r.body.kind === 'approval') assert.doesNotMatch(JSON.stringify([r.body.preview,r.body.detail]), /old_string|new_string|replace_all|content/)
  tested(w.rows())
})
test('許可卡只說人話：指令原樣，說明是一般文字，其他欄位逐行寫，不印整段原始資料', async t => {
  const w = await chat(t), said = async (tool_name, tool_input) => { await w.ask({ tool_name, tool_input }); const { detail, description } = w.card().body; return { detail, description } }
  assert.deepEqual(await said('Bash', { command:'touch a && ls', description:'建立空檔並確認' }), { detail:'touch a && ls', description:'建立空檔並確認' })
  assert.deepEqual(await said('Bash', { command:'ls', description:'列出', dangerouslyDisableSandbox:true }), { detail:'ls', description:'列出\ndangerouslyDisableSandbox：true' })
  assert.deepEqual(await said('Write', { file_path:'/a.txt', content:'一\n二' }), { detail:'/a.txt\n內容：\n  一\n  二', description:undefined })
  assert.deepEqual(await said('Edit', { file_path:'/a.txt', old_string:'舊', new_string:'新' }), { detail:'/a.txt\n原本：舊\n改成：新', description:undefined })
  assert.deepEqual(await said('mcp__x__y', { who:{ name:'甲', tags:['a'] }, n:1 }), { detail:'who：\n  name：甲\n  tags：\n    - a\nn：1', description:undefined })
  for (const r of w.rows()) if (r.body.kind === 'approval') assert.doesNotMatch(r.body.detail + '\n' + r.body.description, /\{"/)
  tested(w.rows())
})
test('改到終端回答：卡片記下這個選擇，聊天說明終端在等；終端答完那句話就收掉', async t => {
  const w = await chat(t), term = w.x.states.get('a'), ask = await w.ask()
  assert.equal(w.choose(w.card(), 'terminal').value.resolution.selectedOptionId, 'terminal'); assert.equal(w.x.told(ask), '')
  assert.equal(w.card().body.terminalTabId, 'a', '紀錄帶著要切過去的分頁'); tested(w.rows())
  const waits = () => w.rows().some(r => r.body.kind === 'status' && /終端裡等你/.test(r.body.text))
  assert.equal(waits(), true); term.status = 'blocked'; await w.x.tick(); term.status = 'working'; await w.x.tick(); assert.equal(waits(), false)
  await w.ask(); term.status = 'blocked'; await w.x.tick(); term.status = 'working'; await w.x.tick()
  assert.equal(w.card().body.resolution.state, 'resolved'); // The row names the option by its label, so the option it points at has to be on the card.
  const { options, resolution } = w.card().body
  assert.equal(options.find(o => o.id === resolution.selectedOptionId)?.label, '已在終端處理'); tested(w.rows())
})
test('提問卡：題目、選項、自己寫都回到 CLI；✕ 拒絕並停下這個回合', async t => {
  const w = await chat(t), input = { questions:[{ question:'哪個？', header:'選', options:[{ label:'甲' }, { label:'乙' }] }] }
  const ask = await w.ask({ tool_name:'AskUserQuestion', tool_input:input }), c = w.card()
  assert.equal(c.body.kind, 'question'); assert.deepEqual(c.body.questions[0].options.map(o => o.label), ['甲','乙'])
  assert.equal(w.answer(c, [{ questionId:'q1', optionIds:['nope'] }]).ok, false); assert.equal(w.x.told(ask), null)
  const done = w.answer(c, [{ questionId:'q1', optionIds:['q1:choice-2'] }])
  assert.equal(done.value.resolution.selectedOptionId, 'q1:choice-2'); assert.deepEqual(decision(w.x.told(ask)).updatedInput.answers, { '哪個？':'乙' })
  const next = await w.ask({ tool_name:'AskUserQuestion', tool_input:input }), d = w.card()
  assert.deepEqual((await w.press('cancel', { prompt:{ itemId:d.itemId, expectedRevision:d.revision } })).value, { cancelled:true })
  assert.equal(decision(w.x.told(next)).interrupt, true); assert.equal(w.card().body.resolution.cancelCause, 'dismissed'); tested(w.rows())
})
test('停止鍵：真的按到終端才算停；停不下來照實拒絕；沒在忙就說沒有停到東西', async t => {
  const w = await chat(t), stopped = await w.press('cancel', {})
  assert.deepEqual(stopped.value, { cancelled:true }); assert.deepEqual(w.x.stops, ['a'])
  await w.hook('Interrupt', { prompt_id:'p' })
  const turn = w.rows().find(r => r.body.kind === 'turn').body; assert.deepEqual([turn.state, turn.outcome], ['interrupted','cancellation'])
  Object.assign(w.x.states.get('a'), { idle:true, status:'idle' }); await w.x.tick(); assert.equal(w.page().working, false)
  assert.deepEqual((await w.press('cancel', {})).value, { cancelled:false })
  await w.hook('UserPromptSubmit', { prompt:'再來', prompt_id:'q' }); w.x.terminal.interrupt = async () => ({ outcome:'still_working' })
  const no = await w.press('cancel', {}); assert.equal(no.ok, false); assert.match(no.refusal.message, /還沒有停下來/)
  assert.deepEqual((await w.press('cancel', { turnId:'old' })).value, { turnId:'old', cancelled:false })
  assert.equal((await w.press('cancel', { turnId:'background-tasks', scope:'background-tasks' })).ok, false)
})
test('撞額度與 API 錯誤留在那個回合裡，本人再說一句就繼續收話；已送到的那句不冒充沒送到', async t => {
  const w = await chat(t); await w.hook('Stop', { prompt_id:'p', last_assistant_message:'好' })
  const go = () => Object.assign(w.x.states.get('a'), { idle:true, status:'idle' })
  for (const [op, error, kind] of [['m1','rate_limit','usage'],['m2','server_error','error']]) {
    go(); assert.equal(w.j.send(sendRequest(id, op, w.page().fence, op)).ok, true); await w.x.tick()
    await w.hook('UserPromptSubmit', { prompt:op, prompt_id:op }); await w.hook('StopFailure', { prompt_id:op, error, last_assistant_message:'API Error' })
    const rows = w.rows(), row = rows.findLast(r => r.body.seatStop), turn = rows.findLast(r => r.body.kind === 'turn')
    assert.equal(row.body.seatStop.kind, kind); assert.equal(row.turnScope.turnItemId, turn.itemId); assert.equal(turn.body.outcome, 'failure')
    assert.equal(w.page().submissions.find(s => s.clientMessageId === op).dispatchState, 'accepted'); tested(rows)
  }
  assert.equal(w.card(), undefined)
})
test('說不準的卡住是聊天裡的一列，不蓋住輸入框；按了「重新收話」才再收話', async t => {
  const w = await chat(t); await w.hook('Stop', { prompt_id:'p' }); Object.assign(w.x.states.get('a'), { idle:true, status:'idle' })
  w.j.send(sendRequest(id, 'lost', w.page().fence, '沒回音')); await w.x.tick(); w.x.elapse(200); await w.x.tick()
  const row = () => w.rows().findLast(r => r.body.seatStop)
  assert.equal(w.card(), undefined, 'nothing to answer, so the box stays free'); tested(w.rows())
  assert.deepEqual(row().body.seatStop, { kind:'unconfirmed', held:true }); assert.match(row().body.text, /不會重送/)
  assert.deepEqual(await w.j.takeAgain({ sessionId:id, itemId:row().itemId }), { ok:true })
  assert.equal(w.x.seat().fault, null); assert.equal(row().body.seatStop.held, undefined); await w.x.tick(); assert.equal(w.x.sent.length, 1)
})
test('計畫不在卡片上答；主機重開後舊卡片改指向終端，提問則直接收起', async t => {
  const w = await chat(t); await w.hook('PermissionRequest', { prompt_id:'p', tool_name:'ExitPlanMode', tool_input:{ plan:'x' } })
  assert.deepEqual(w.card().body.options, []); assert.match(w.card().body.description, /終端分頁/)
  assert.equal(w.card().body.terminalTabId, 'a')
  await w.ask(); w.j.close(); w.x.restart(); w.options.driver = w.x.d; w.open()
  assert.deepEqual(w.card().body.options, []); assert.equal(w.card().body.resolution.state, 'pending')
  assert.equal(w.card().body.terminalTabId, 'a', '交還原終端後仍可從卡片過去')
  await w.ask({ tool_name:'AskUserQuestion', tool_input:{ questions:[{ question:'?', options:[{ label:'1' }] }] } })
  w.j.close(); w.x.restart(); w.options.driver = w.x.d; w.open(); assert.equal(w.card().body.resolution.state, 'cancelled')
  assert.ok(w.rows().some(r => r.body.kind === 'status' && /終端裡等你/.test(r.body.text)))
})
test('許可模式：沒挑就是本人自己的設定，顯示 CLI 回報的；挑了才換，換不成照實拒絕', async t => {
  const picks = [], pick = { mode:null, change:async m => { if (m === 'auto') throw Object.assign(Error('No such mode here.'), { code:'invalid_argument' }); picks.push(m); pick.mode = m } }
  let known = pick
  const w = await chat(t, { permissionOf:() => known }), current = () => w.j.options({ sessionId:id }).current
  assert.deepEqual([current().permissionMode, current().reportedPermissionMode], ['own','ask'])
  assert.deepEqual((await w.press('setOption', { key:'permissionMode', value:'accept-edits' })).value, { key:'permissionMode', value:'accept-edits' })
  assert.deepEqual(picks, ['accept-edits']); assert.equal(current().permissionMode, 'accept-edits')
  assert.equal((await w.press('setOption', { key:'permissionMode', value:'auto' })).refusal.message.startsWith('No such mode here.'), true)
  assert.equal((await w.press('setOption', { key:'model', value:'x' })).refusal.code, 'structured_agent_session_unsupported')
  assert.equal('permissionModeWaits' in current(), false)
  known = { mode:'auto', waits:true }; assert.deepEqual([current().permissionMode, current().runningPermissionMode, current().permissionModeWaits], ['auto','ask',true], '挑了、還沒換：兩個都說')
  known = { mode:null, why:'群組成員不行。' }; assert.match((await w.press('setOption', { key:'permissionMode', value:'ask' })).refusal.message, /群組成員/)
})
test('以前從聊天送出的斜線指令：CLI 不當成回合回報，聊天仍留著那一句，並說結果在哪裡看', async t => {
  const w = await chat(t); await w.hook('Stop', { prompt_id:'p', last_assistant_message:'好' })
  const go = () => Object.assign(w.x.states.get('a'), { idle:true, status:'idle' })
  // Taken by a version before this one; the chat sends no such line any more.
  go(); assert.equal(w.j.send(sendRequest(id, 'c1', w.page().fence, '/cost')).ok, false)
  w.x.enqueue('/cost', { dedupeKey:JSON.stringify(['session',id,'c1']), origin:{ kind:'session', sessionId:id, clientMessageId:'c1', payloadFingerprint:'0'.repeat(64), fence:w.page().fence } }); await w.x.tick()
  go(); w.x.elapse(3000); await w.x.tick(); w.j.sync?.()
  const said = () => w.rows().map(r => r.body.kind === 'message' ? r.body.blocks[0].text : r.body.text ?? r.body.kind)
  assert.deepEqual(said().slice(-2), ['/cost', '指令已送進終端。CLI 不回報指令的結果，請到終端分頁看。'])
  assert.equal(w.page().submissions.find(s => s.clientMessageId === 'c1').dispatchState, 'accepted')
  go(); assert.equal(w.j.send(sendRequest(id, 'c2', w.page().fence, '/clear')).ok, true); await w.x.tick()
  await w.hook('SessionEnd', { reason:'clear' }); await w.hook('SessionStart', { session_id:'two', source:'clear' })
  assert.equal(said().at(-2), '/clear', '先看到自己說的，再看到從這裡重新開始'); assert.match(said().at(-1), /新的對話從這裡開始/)
  tested(w.rows()); const before = said(); w.j.close(); w.open(); assert.deepEqual(said(), before)
})
test('換了許可模式：聊天多一列白話說明，只寫一次，重開仍在', async t => {
  const w = await chat(t), notes = () => w.rows().filter(r => r.body.kind === 'status' && /許可模式/.test(r.body.text)).map(r => r.body.text)
  await w.hook('Stop', { prompt_id:'p' }); w.names.delete('a'); w.x.add('a2'); w.names.set('a2', id)
  w.j.renewed({ sessionId:id, seatId:'a2', mode:'accept-edits' }); w.j.renewed({ sessionId:id, seatId:'a2', mode:'accept-edits' })
  assert.deepEqual(notes(), ['許可模式改成 Accept edits，Claude Code 已用新模式接續重開。'])
  w.j.close(); w.open(); assert.equal(notes().length, 1); tested(w.rows())
})
test('等人的時候，狀態說得出是在等許可還是等回答，用的是題目或指令本身', async t => {
  const w = await chat(t), seen = []
  w.j.subscribeStatus({}, e => { if (e.type === 'status') seen.push(e.session) })
  await w.ask({ tool_input:{ command:'touch a', description:'說明' } })
  assert.equal(seen.at(-1).status, 'attention'); assert.deepEqual(seen.at(-1).awaitsApproval, { tool:'Bash', input:'touch a' })
  w.choose(w.card(), 'allow')
  await w.ask({ tool_name:'AskUserQuestion', tool_input:{ questions:[{ question:'哪個？', options:[{ label:'甲' }] }] } })
  const now = seen.at(-1); assert.equal(now.status, 'attention'); assert.equal(now.awaitsApproval, undefined)
  assert.deepEqual([now.awaitsBlockingQuestion, now.attentionAsksOnlyQuestions], [{ text:'哪個？' }, true])
})
