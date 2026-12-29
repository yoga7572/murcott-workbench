// What the person says while the CLI is not ready: kept here where it can be seen, changed and deleted,
// typed one at a time after a turn that ended well, and never twice.
import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { until } from './patience.mjs'
import { harness, sendRequest } from './session-fixtures/harness.mjs'
import { mutation, sentAgain } from '../core/session/lib/session-lib.generated.mjs'
import { bodyHash, message } from '../core/session/journal.mjs'

const id = 'session-a'
async function chat(t) {
  const h = harness(t); let n = 0
  const w = { h, x:h.x, hook:h.hook, get j() { return h.j },
    page:() => h.j.history({ sessionId:id, direction:'tail' }).page,
    cards:() => w.page().queuedMessages.map(m => m.body.blocks.at(-1).text),
    pause:() => w.page().queuePause?.reason ?? null,
    state:op => w.page().submissions.find(s => s.clientMessageId === op)?.dispatchState,
    said:() => w.page().items.map(i => i.body.kind === 'message' ? i.body.blocks[0].text : i.body.text ?? i.body.title ?? i.body.kind),
    typed:() => h.x.sent.map(s => s.text),
    send:(op, text) => h.j.send(sendRequest(id, op, w.page().fence, text, { delivery:'queue-if-active' })),
    press(name, fields, op = 'press-'+ ++n) {
      const method = 'agentSession.'+name
      return h.j[name]({ envelope:{ sessionId:id, clientOperationId:op, expectedRuntimeFence:w.page().fence,
        payloadFingerprint:mutation.structuredAgentSessionPayloadFingerprint({ method, sessionId:id, fields }) }, ...fields })
    },
    edit:(op, was, text) => w.press('queuedMessageUpdate', { messageId:op, expectedBodyFingerprint:bodyHash(id, message('user', was)), text }),
    idle:() => Object.assign(h.x.states.get('a'), { idle:true, status:'idle' }),
    async done(pid) { w.idle(); await h.hook('Stop', { prompt_id:pid, last_assistant_message:'好了' }); await h.x.tick() },
    got:(pid, prompt) => h.hook('UserPromptSubmit', { prompt_id:pid, prompt }),
    restart() { h.j.close(); h.x.restart(); h.options.driver = h.x.d; h.open() } }
  await h.hook('SessionStart')
  assert.ok(w.send('one', '第一句').ok); await h.x.tick(); await w.got('p1', '第一句')
  return w
}

test('忙的時候說的話是一張卡，沒有寫進終端；改、刪都生效，正常結束後照順序一則一則送，一字不改', async t => {
  const w = await chat(t)
  for (const [i, op] of ['two','three','four'].entries())
    assert.deepEqual(w.send(op, op+' 原話').value, { clientMessageId:op, queued:{ messageId:op, position:i, state:'waiting' } })
  await w.x.tick(); assert.deepEqual(w.typed(), ['第一句']); assert.deepEqual(w.cards(), ['two 原話','three 原話','four 原話'])
  assert.equal(w.state('two'), undefined); assert.equal(w.pause(), null); assert.equal(w.page().nextQueuedMessageId, 'two')
  const changed = '  改過的\n第二行  '
  const saved = w.edit('two', 'two 原話', changed).value
  assert.deepEqual(saved, { status:'updated', messageId:'two', fingerprint:bodyHash(id, message('user', changed)) })
  assert.equal(w.edit('two', 'two 原話', '另一個視窗的舊稿').value.status, 'changed')
  assert.equal(w.edit('two', changed, changed).value.status, 'unchanged')
  assert.equal(w.edit('two', changed, ' ').ok, false)
  assert.deepEqual(w.press('queuedMessageDelete', { messageId:'three' }).value, { deleted:true, messageId:'three' })
  assert.deepEqual(w.press('queuedMessageDelete', { messageId:'three' }).value, { deleted:false, messageId:'three', disposition:'withdrawn' })
  assert.deepEqual(w.cards(), [changed,'four 原話'])
  await w.done('p1'); assert.deepEqual(w.typed(), ['第一句',changed]); assert.deepEqual(w.cards(), ['four 原話'])
  // Typed, not yet received: in the chat already, and no longer to be changed.
  assert.equal(w.state('two'), 'pending'); assert.equal(w.page().submissions.find(s => s.clientMessageId === 'two').payloadFingerprint, saved.fingerprint)
  assert.equal(w.said().at(-1), changed); assert.equal(w.edit('two', changed, 'x').value.disposition, 'dispatched')
  assert.equal(w.press('queuedMessageDelete', { messageId:'two' }).value.disposition, 'dispatched')
  await w.got('p2', changed); assert.equal(w.state('two'), 'accepted')
  const items = w.page().items, turn = items.findLast(i => i.body.kind === 'turn'), user = items.find(i => i.itemId === turn.body.userItemId)
  assert.equal(items.filter(i => i.body.blocks?.[0].text === changed).length, 1); assert.equal(user.turnScope.turnItemId, turn.itemId)
  await w.done('p2'); await w.got('p3', 'four 原話'); await w.done('p3')
  assert.deepEqual(w.typed(), ['第一句',changed,'four 原話']); assert.equal(w.said().includes('three 原話'), false); assert.equal(w.state('three'), undefined)
})

test('開著的畫面跟著每次變動收到整張排隊清單；改的時候那一則和後面的都不會被送走', async t => {
  const w = await chat(t), frames = [], stop = w.j.subscribe({ sessionId:id }, f => frames.push(f)); t.after(() => stop())
  w.send('two', 'B'); assert.deepEqual(frames.at(-1).queuedMessages.map(m => m.messageId), ['two'])
  const hold = (action, more) => w.j.queuedMessageEditHold({ sessionId:id, messageId:'two', editId:'e', action, ...more })
  const expectedBodyFingerprint = bodyHash(id, message('user', 'B'))
  assert.equal(hold('acquire', { expectedBodyFingerprint:'0'.repeat(64) }).status, 'changed')
  assert.equal(hold('renew').status, 'expired')
  assert.deepEqual(hold('acquire', { expectedBodyFingerprint }), { status:'held', fingerprint:expectedBodyFingerprint, leaseDurationMs:120000, remainingMs:120000 })
  assert.equal(frames.at(-1).nextQueuedMessageId, null)
  await w.done('p1'); assert.deepEqual(w.typed(), ['第一句'])
  assert.equal(w.edit('two', 'B', 'B2').value.status, 'updated'); await w.x.tick(); assert.equal(w.typed().length, 1)
  assert.equal(hold('release').status, 'released'); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','B2'])
  assert.equal(hold('renew').status, 'gone'); assert.deepEqual(frames.at(-1).queuedMessages, [])
})

test('改到一半人不見了，兩分鐘後照常送', async t => {
  const w = await chat(t); w.send('two', 'B')
  w.j.queuedMessageEditHold({ sessionId:id, messageId:'two', editId:'e', action:'acquire', expectedBodyFingerprint:bodyHash(id, message('user', 'B')) })
  await w.done('p1'); w.x.elapse(119_999); await w.x.tick(); assert.equal(w.typed().length, 1)
  w.x.elapse(1); await w.x.tick(); assert.equal(w.typed().length, 2)
})

for (const [how, reason, end] of [
  ['API 出錯', 'error', w => w.hook('StopFailure', { prompt_id:'p1', error:'server_error' })],
  ['撞額度', 'usage', w => w.hook('StopFailure', { prompt_id:'p1', error:'rate_limit' })],
  ['按停止', 'stopped', async w => { w.x.terminal.interrupt = async () => { w.idle(); return { outcome:'stopped' } }; await w.press('cancel', {}); w.x.elapse(3000); await w.x.tick() }],
  ['在終端按 Esc', 'stopped', w => w.hook('Interrupt', { prompt_id:'p1' })],
  ['許可被取消', 'stopped', async w => { await w.hook('PermissionRequest', { prompt_id:'p1', tool_name:'Bash', tool_input:{ command:'ls' }, _ask:randomUUID() })
    const card = w.page().items.findLast(i => i.body.kind === 'approval')
    await w.press('cancel', { prompt:{ itemId:card.itemId, expectedRevision:card.revision } }); await w.hook('Interrupt', { prompt_id:'p1' }) }]
]) test('前一回合不是正常結束（'+how+'）：佇列暫停並說明，不自己往下送；本人按了繼續才送', async t => {
  const w = await chat(t); w.send('two', 'B'); w.send('three', 'C')
  await end(w); w.idle(); w.x.elapse(10_000); await w.x.tick(); await w.x.tick()
  assert.equal(w.pause(), reason); assert.deepEqual(w.typed(), ['第一句']); assert.equal(w.page().nextQueuedMessageId, null)
  // Another one said meanwhile stands behind them, and does not send them off.
  w.send('four', 'D'); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句']); assert.deepEqual(w.cards(), ['B','C','D'])
  assert.equal(w.page().items.some(i => i.body.kind === 'approval' && i.body.resolution.state === 'pending'), false, 'one place to go on, not two')
  w.restart(); await w.x.tick(); assert.equal(w.pause(), reason); assert.deepEqual(w.typed(), ['第一句'])
  assert.deepEqual((await w.press('queuedMessagesResume', {})).value, { resumed:true }); assert.equal(w.pause(), null)
  await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','B'])
  assert.deepEqual((await w.press('queuedMessagesResume', {})).value, { resumed:false })
})

test('暫停時把排隊的全刪掉，下一句就直接送；停止之後才說的話不用再按一次', async t => {
  const w = await chat(t); w.send('two', 'B'); await w.hook('StopFailure', { prompt_id:'p1', error:'server_error' }); w.idle()
  assert.equal(w.pause(), 'error'); w.press('queuedMessageDelete', { messageId:'two' }); assert.equal(w.pause(), null)
  assert.equal(w.send('three', 'C').value.submission.dispatchState, 'pending'); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','C'])
  await w.got('p2', 'C'); w.x.terminal.interrupt = async () => { w.idle(); return { outcome:'stopped' } }
  await w.press('cancel', {}); w.send('four', 'D'); w.x.elapse(3000); await w.x.tick(); w.x.elapse(3000); await w.x.tick()
  assert.deepEqual(w.typed(), ['第一句','C','D']); assert.equal(w.pause(), null)
})

test('停止鍵沒有停成：回合照跑，佇列照舊', async t => {
  const w = await chat(t); w.send('two', 'B'); w.x.terminal.interrupt = async () => { throw Error('no') }
  assert.equal((await w.press('cancel', {})).ok, false); assert.equal(w.pause(), null)
  await w.done('p1'); assert.deepEqual(w.typed(), ['第一句','B'])
})

test('寫不進終端：那句留在聊天裡標成沒送到，不重送，後面的等本人', async t => {
  const w = await chat(t), send = w.x.terminal.send; w.send('two', 'B'); w.send('three', 'C')
  w.x.terminal.send = async () => { throw Object.assign(Error('refused'), { notSent:true }) }
  await w.done('p1'); assert.equal(w.state('two'), 'rejected'); assert.equal(w.said().includes('B'), true); assert.deepEqual(w.cards(), ['C']); assert.equal(w.pause(), 'not_sent')
  assert.equal(w.page().submissions.find(s => s.clientMessageId === 'two').queuedMessageId, undefined, 'the message shows it, not a card')
  w.x.terminal.send = send; w.idle(); w.x.elapse(10_000); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句'])
  await w.press('queuedMessagesResume', {}); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','C'])
})

test('貼上後中斷自動回車，原句留在聊天，重開也不代送原句或下一句', async t => {
  const w = await chat(t), entered = []
  w.send('two', 'B'); w.send('three', 'C')
  w.x.terminal.send = async (_, text) => {
    entered.push(text)
    throw Object.assign(Error('submit withheld'), { kind:'delivery_interrupted' })
  }
  await w.done('p1')
  const check = () => {
    const b = w.page().submissions.find(s => s.clientMessageId === 'two')
    assert.deepEqual([b.dispatchState,b.reason], ['unknown','delivery_interrupted'])
    assert.deepEqual(entered, ['B'])
    assert.equal(w.said().filter(text => text === 'B').length, 1)
    assert.deepEqual(w.cards(), ['C'])
    assert.equal(w.pause(), 'unconfirmed')
  }
  check()
  w.restart(); w.idle(); w.x.elapse(10000); await w.x.tick()
  check()
})

for (const how of ['一直沒有回報','主機重開']) test('打進去了但等不到確認（'+how+'）：標成無法確認，不重送，後面的等本人', async t => {
  const w = await chat(t); w.send('two', 'B'); w.send('three', 'C'); await w.done('p1'); assert.equal(w.state('two'), 'pending')
  if (how === '主機重開') w.restart(); else w.x.elapse(100)
  w.idle(); await w.x.tick(); assert.equal(w.state('two'), 'unknown'); assert.equal(w.said().filter(x => x === 'B').length, 1)
  assert.equal(w.pause(), 'unconfirmed'); w.x.elapse(10_000); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','B'])
  await w.press('queuedMessagesResume', {}); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','B','C']); assert.equal(w.state('two'), 'unknown')
})

// The terminal takes its time with a line: `take()` answers for it, `refuse()` says that nothing was typed.
function slowTerminal(w) {
  const send = w.x.terminal.send, slow = {}
  w.x.terminal.send = (...a) => new Promise((done, no) => {
    slow.take = () => done(send(...a)); slow.refuse = () => no(Object.assign(Error('refused'), { notSent:true }))
  })
  return slow
}
const states = w => w.page().queuedMessages.map(m => m.body.blocks[0].text + ':' + m.state)
test('輪到的那張在主機打進終端的那段時間是「正在送出」：還是一張卡，改不了也刪不掉；打完才成為聊天裡的一句', async t => {
  const w = await chat(t), frames = [], stop = w.j.subscribe({ sessionId:id }, f => frames.push(f)); t.after(() => stop())
  w.send('two', 'B'); w.send('three', 'C'); assert.deepEqual(states(w), ['B:waiting','C:waiting'])
  await w.hook('Stop', { prompt_id:'p1', last_assistant_message:'好了' }); w.idle()
  const slow = slowTerminal(w), round = w.x.tick(); await until(() => slow.take)
  assert.deepEqual(frames.at(-1).queuedMessages.map(m => [m.messageId, m.position, m.state]), [['two',0,'sending'],['three',1,'waiting']])
  assert.deepEqual([w.state('two'), w.said().includes('B'), w.pause()], [undefined, false, null], 'in one place at a time')
  assert.equal(w.edit('two', 'B', 'B2').value.status, 'gone'); assert.equal(w.press('queuedMessageDelete', { messageId:'two' }).value.disposition, 'dispatched')
  slow.take(); await round
  assert.deepEqual([states(w), w.state('two'), w.said().at(-1), w.typed()], [['C:waiting'], 'pending', 'B', ['第一句','B']])
})

test('正在送出卻沒打進去：卡變成聊天裡「沒送到」的那句，後面的暫停', async t => {
  const w = await chat(t); w.send('two', 'B'); w.send('three', 'C'); await w.hook('Stop', { prompt_id:'p1', last_assistant_message:'好了' }); w.idle()
  const slow = slowTerminal(w), round = w.x.tick(); await until(() => slow.refuse); assert.deepEqual(states(w), ['B:sending','C:waiting'])
  slow.refuse(); await round
  assert.deepEqual([states(w), w.state('two'), w.pause()], [['C:waiting'], 'rejected', 'not_sent'])
})

test('正在送出時席位被換掉：那句不會不見，留在聊天裡等結果，之後標成無法確認', async t => {
  const w = await chat(t); w.send('two', 'B'); await w.hook('Stop', { prompt_id:'p1', last_assistant_message:'好了' }); w.idle()
  const slow = slowTerminal(w), round = w.x.tick(); await until(() => slow.take); assert.deepEqual(states(w), ['B:sending'])
  w.x.add('a2'); w.h.names.delete('a'); w.h.names.set('a2', id); w.j.sync()
  assert.deepEqual([states(w), w.state('two'), w.said().at(-1)], [[], 'pending', 'B'])
  slow.take(); await round; w.x.states.get('a').alive = false; await w.x.tick(); w.j.sync(); assert.equal(w.state('two'), 'unknown')
})

test('主機關著時 CLI 已回報收到：重開後是送到了，不是無法確認', async t => {
  const w = await chat(t); w.send('two', 'B'); await w.done('p1')
  w.x.put('UserPromptSubmit', { prompt_id:'p2', prompt:'B' }); w.restart(); await w.x.tick()
  assert.equal(w.state('two'), 'accepted'); assert.equal(w.pause(), null)
})

test('主機重開後佇列還在，改得了，也照常接著送', async t => {
  const w = await chat(t); w.send('two', 'B'); w.send('three', 'C'); w.restart()
  assert.deepEqual(w.cards(), ['B','C']); assert.equal(w.edit('two', 'B', 'B2').value.status, 'updated')
  await w.done('p1'); assert.deepEqual(w.typed(), ['第一句','B2'])
})

test('席位停著時對無法確認的那句連按兩次「再次傳送」：是一張暫停中的卡，最後進終端只有一份', async t => {
  const w = await chat(t); w.send('two', 'B'); await w.done('p1'); w.x.elapse(100); w.idle(); await w.x.tick()
  const of = op => w.page().submissions.find(s => s.clientMessageId === op)
  assert.equal(w.state('two'), 'unknown'); assert.equal(of('two').sentAgain, undefined)
  const again = () => sentAgain.sentAgainMessageId('two', of('two').sentAgain), first = again()
  assert.equal(first, 'two:again:0')
  // The second press left the page before the first was answered: the same words under the same id.
  const press = sendRequest(id, first, w.page().fence, 'B', { delivery:'queue-if-active' })
  assert.deepEqual([(await w.j.send(press)).ok, (await w.j.send(press)).ok], [true, true])
  assert.deepEqual([w.cards(), w.pause()], [['B'], 'unconfirmed']); assert.deepEqual(of('two').sentAgain, { copy:0, out:true })
  assert.equal(again(), null, 'the button is gone')
  await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','B'])
  // Taken back from the queue, it can be asked for again, and that is another copy.
  w.press('queuedMessageDelete', { messageId:first }); assert.deepEqual([again(), w.cards()], ['two:again:1', []])
  w.send('two:again:1', 'B'); assert.equal(again(), null); w.restart(); assert.equal(again(), null)
  await w.press('queuedMessagesResume', {}); await w.x.tick(); w.idle(); await w.x.tick()
  assert.deepEqual(w.typed(), ['第一句','B','B'], 'the one in doubt, and one more')
})

test('hook 說閒著、終端說還在忙：只要沒打進去就是一張改得了、刪得掉的卡', async t => {
  const w = await chat(t); await w.hook('Stop', { prompt_id:'p1', last_assistant_message:'好了' })
  w.x.terminal.inspect = async () => ({ alive:true, idle:false, turn:0, status:'working' }); await w.x.tick(); await w.x.tick()
  w.send('two', 'B'); w.send('three', 'C'); await w.x.tick()
  assert.deepEqual(w.typed(), ['第一句']); assert.deepEqual([w.cards(), w.pause(), w.state('two')], [['B','C'], null, undefined])
  assert.equal(w.edit('two', 'B', 'B2').value.status, 'updated')
  assert.equal(w.press('queuedMessageDelete', { messageId:'three' }).value.deleted, true); assert.deepEqual(w.cards(), ['B2'])
})

test('送出時看似閒著，要打字時終端才忙起來：沒打進去的那句也變成卡', async t => {
  const w = await chat(t), look = w.x.terminal.inspect; await w.done('p1')
  w.x.terminal.inspect = async () => ({ alive:true, idle:false, turn:0, status:'working' })
  assert.equal(w.send('two', 'B').ok, true); await w.x.tick()
  assert.deepEqual([w.typed(), w.cards(), w.state('two')], [['第一句'], ['B'], undefined])
  assert.equal(w.edit('two', 'B', 'B2').value.status, 'updated')
  w.x.terminal.inspect = look; w.idle(); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','B2'])
})

test('標成無法確認後 CLI 才回報收到：併回那一列，成了送到了；佇列仍等本人', async t => {
  const w = await chat(t); w.send('two', 'B'); w.send('three', 'C'); await w.done('p1'); w.x.elapse(100); w.idle(); await w.x.tick()
  assert.equal(w.state('two'), 'unknown')
  await w.got('p2', 'B'); assert.equal(w.state('two'), 'accepted'); assert.equal(w.said().filter(x => x === 'B').length, 1)
  assert.deepEqual([w.cards(), w.pause()], [['C'], 'unconfirmed']); await w.done('p2'); assert.deepEqual(w.typed(), ['第一句','B'])
  const items = w.page().items, turn = items.findLast(i => i.body.kind === 'turn'), mine = items.find(i => i.body.blocks?.[0].text === 'B')
  assert.equal(mine.turnScope.turnItemId, turn.itemId, 'its answer belongs to it')
})

const failed = w => Object.assign(w.x.states.get('a'), { idle:false, status:'error' }) // the backend's word until the next turn
test('回合失敗後終端後端一直說 error：重新收話之後再說一句，那句進得了終端', async t => {
  for (const pressed of [true, false]) {
    const w = await chat(t); failed(w); await w.hook('StopFailure', { prompt_id:'p1', error:'server_error' })
    if (pressed) {
      const row = w.page().items.findLast(i => i.body.seatStop)
      assert.deepEqual(await w.j.takeAgain({ sessionId:id, itemId:row.itemId }), { ok:true }); await w.x.tick()
      assert.equal(w.x.seat().state, 'idle')
    }
    assert.equal(w.send('two', 'B').ok, true); await w.x.tick()
    assert.deepEqual([w.typed(), w.cards()], [['第一句','B'], []]); await w.got('p2', 'B'); assert.equal(w.state('two'), 'accepted')
  }
})

test('失敗時已有排隊、後端說 error：按「繼續」就照順序送', async t => {
  const w = await chat(t); w.send('two', 'B'); failed(w); await w.hook('StopFailure', { prompt_id:'p1', error:'server_error' })
  await w.x.tick(); assert.deepEqual([w.typed(), w.cards(), w.pause()], [['第一句'], ['B'], 'error'])
  await w.press('queuedMessagesResume', {}); await w.x.tick(); assert.deepEqual([w.typed(), w.cards()], [['第一句','B'], []])
})

test('後端說 error 但席位以為還在跑：不送，而且是一張改得了、刪得掉的卡', async t => {
  // A turn of the person's own, typed in the terminal: no line of the chat is under way that would hold it back.
  const w = await chat(t); await w.done('p1'); await w.got('own', '在終端打的'); failed(w); await w.x.tick()
  w.send('two', 'B'); w.send('three', 'C'); await w.x.tick(); await w.x.tick()
  assert.deepEqual([w.typed(), w.cards(), w.pause()], [['第一句'], ['B','C'], null])
  assert.equal(w.edit('two', 'B', 'B2').value.status, 'updated'); assert.equal(w.press('queuedMessageDelete', { messageId:'three' }).value.deleted, true)
  // The turn did go on, and ended well.
  await w.done('own'); assert.deepEqual(w.typed(), ['第一句','B2'])
})

test('卡在後端忙、還沒打進去就被殺掉的 CLI：那句留在佇列、暫停並說明', async t => {
  const w = await chat(t); await w.done('p1'); w.x.terminal.inspect = async () => ({ alive:true, idle:false, turn:0, status:'working' })
  w.send('two', 'B'); await w.x.tick(); assert.deepEqual(w.cards(), ['B'])
  w.x.terminal.inspect = async () => ({ alive:false }); await w.x.tick(); await w.x.tick()
  assert.deepEqual([w.typed(), w.cards(), w.pause(), w.state('two')], [['第一句'], ['B'], 'ended', undefined])
  // As with a member of a room, this host cannot start that CLI again, so it does not say that "Resume" does.
  assert.deepEqual(w.page().queuePause, { reason:'ended' })
})

test('先無法確認、之後才說的話：遲到的回報併回那一句，但暫停不會自己解除', async t => {
  const w = await chat(t); w.send('two', 'B'); await w.done('p1'); w.x.elapse(100); w.idle(); await w.x.tick()
  assert.deepEqual([w.state('two'), w.cards()], ['unknown', []], 'nothing waited when it stopped')
  w.send('three', 'C'); await w.x.tick(); assert.deepEqual([w.cards(), w.pause(), w.x.seat().pause], [['C'], 'unconfirmed', 'unconfirmed'])
  await w.got('p2', 'B'); assert.deepEqual([w.state('two'), w.pause()], ['accepted', 'unconfirmed'])
  await w.done('p2'); await w.x.tick(); assert.deepEqual([w.typed(), w.cards(), w.pause()], [['第一句','B'], ['C'], 'unconfirmed'])
  assert.deepEqual((await w.press('queuedMessagesResume', {})).value, { resumed:true }); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','B','C'])
})

test('主機在打字途中被打斷再重開：遲到的回報與正常結束都不會替本人把後面的送出', async t => {
  const w = await chat(t), send = w.x.terminal.send; await w.done('p1')
  w.x.terminal.send = async (h, text) => { w.x.sent.push({ text }); return new Promise(() => {}) }
  w.send('two', 'B'); w.x.tick(); await new Promise(r => setImmediate(() => setImmediate(r)))
  assert.deepEqual(w.typed(), ['第一句','B']); w.send('three', 'C'); w.x.terminal.send = send; w.restart()
  assert.deepEqual([w.cards(), w.pause(), w.x.seat().pause], [['C'], 'unconfirmed', 'unconfirmed'])
  await w.got('p2', 'B'); await w.done('p2'); await w.x.tick()
  assert.deepEqual([w.state('two'), w.typed(), w.cards(), w.pause()], ['accepted', ['第一句','B'], ['C'], 'unconfirmed'])
  await w.press('queuedMessagesResume', {}); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','B','C'])
})

test('無法確認之後才排的話，按「重新收話」也還是暫停', async t => {
  const w = await chat(t); w.send('two', 'B'); await w.done('p1'); w.x.elapse(100); w.idle(); await w.x.tick(); w.send('three', 'C')
  const row = w.page().items.findLast(i => i.body.seatStop)
  assert.deepEqual(await w.j.takeAgain({ sessionId:id, itemId:row.itemId }), { ok:true }); w.idle(); await w.x.tick(); await w.x.tick()
  assert.deepEqual([w.x.seat().fault, w.typed(), w.cards(), w.pause()], [null, ['第一句','B'], ['C'], 'unconfirmed'])
})

test('許可卡按 ✕ 當下就暫停佇列，不等 CLI 說回合斷了', async t => {
  const w = await chat(t); w.send('two', 'B')
  await w.hook('PermissionRequest', { prompt_id:'p1', tool_name:'Bash', tool_input:{ command:'ls' }, _ask:randomUUID() })
  const card = w.page().items.findLast(i => i.body.kind === 'approval')
  await w.press('cancel', { prompt:{ itemId:card.itemId, expectedRevision:card.revision } }); assert.equal(w.pause(), 'stopped')
  await w.done('p1'); assert.deepEqual([w.typed(), w.cards(), w.pause()], [['第一句'], ['B'], 'stopped'])
})

test('「繼續」進行到一半又有回合出錯：那個新的暫停不被一併解除', async t => {
  const w = await chat(t), look = w.x.terminal.inspect; w.send('two', 'B'); await w.hook('StopFailure', { prompt_id:'p1', error:'server_error' })
  await w.got('own', '在終端打的'); w.idle()
  w.x.terminal.inspect = async h => { w.x.terminal.inspect = look; w.x.put('StopFailure', { prompt_id:'own', error:'server_error' }); return look(h) }
  // Told apart from a press where nothing was paused any more: the page has to say something here.
  assert.deepEqual((await w.press('queuedMessagesResume', {})).value, { resumed:false, pausedAgain:true })
  await w.x.tick(); assert.deepEqual([w.typed(), w.cards(), w.pause()], [['第一句'], ['B'], 'error'])
  assert.deepEqual((await w.press('queuedMessagesResume', {})).value, { resumed:true }); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','B'])
})

const terminalOnly = r => { assert.equal(r.ok, false); assert.equal(r.refusal.code, 'agent_session_operation_invalid'); assert.match(r.refusal.message, /只送得了 \/clear.*終端分頁/) }
test('主機自己也擋：除了 /clear，以 / 開頭的話不收，什麼都沒排進去', async t => {
  const w = await chat(t)
  for (const [i, text] of ['/model opus','/compact',' /cost','/clear now','/','/tmp 滿了'].entries()) terminalOnly(w.send('no-'+i, text))
  assert.deepEqual([w.cards(), w.x.rows().length], [[], 1])
  assert.equal(w.send('path', '/Users/a/b 看一下').ok, true); assert.equal(w.send('clear', '/clear').ok, true); assert.deepEqual(w.cards(), ['/Users/a/b 看一下','/clear'])
})

test('排隊的卡也不能改成 /clear 以外的指令；卡留著原來的字', async t => {
  const w = await chat(t); w.send('two', 'B'); terminalOnly(w.edit('two', 'B', '/compact')); assert.deepEqual(w.cards(), ['B'])
  assert.equal(w.edit('two', 'B', '/clear').value.status, 'updated'); await w.done('p1'); assert.deepEqual(w.typed(), ['第一句','/clear'])
})

test('以路徑開頭的話不是指令：遲遲沒有回報是無法確認，不說成指令已送進終端', async t => {
  const w = await chat(t); await w.done('p1'); assert.equal(w.send('two', '/Users/a/b look').ok, true); await w.x.tick()
  w.idle(); w.x.elapse(3000); await w.x.tick()
  assert.equal(w.state('two'), 'unknown'); assert.equal(w.said().some(x => /指令已送進終端/.test(x)), false)
})

test('「重新收話」不取消也不送排隊的卡，佇列還是暫停；要按「繼續」才照順序送', async t => {
  const w = await chat(t); w.send('two', 'B'); w.send('three', 'C'); await w.hook('StopFailure', { prompt_id:'p1', error:'server_error' }); w.idle()
  const row = w.page().items.findLast(i => i.body.seatStop)
  assert.deepEqual(await w.j.takeAgain({ sessionId:id, itemId:row.itemId }), { ok:true })
  w.idle(); await w.x.tick(); await w.x.tick()
  assert.deepEqual([w.typed(), w.cards(), w.pause(), w.x.seat().fault], [['第一句'], ['B','C'], 'error', null])
  await w.press('queuedMessagesResume', {}); await w.x.tick(); assert.deepEqual([w.typed(), w.cards()], [['第一句','B'], ['C']])
})

test('/clear 忙時一樣排隊；送到後說新的對話從這裡開始，舊的不重播，下一句照常', async t => {
  const w = await chat(t); w.send('clear', '/clear'); w.send('next', '還在嗎'); assert.deepEqual(w.cards(), ['/clear','還在嗎'])
  await w.done('p1'); assert.deepEqual(w.typed(), ['第一句','/clear']); assert.deepEqual(w.said(), ['第一句','turn','好了','/clear'])
  await w.hook('SessionEnd', { reason:'clear' }); await w.hook('SessionStart', { session_id:'two', source:'clear' })
  const after = ['第一句','turn','好了','/clear','新的對話從這裡開始；CLI 不記得上面說過的內容。']
  assert.equal(w.state('clear'), 'accepted'); assert.deepEqual(w.said(), after)
  assert.equal(w.page().items.filter(i => i.body.presentation === 'context-cleared').length, 1)
  w.idle(); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','/clear','還在嗎'])
  await w.hook('UserPromptSubmit', { session_id:'two', prompt_id:'p2', prompt:'還在嗎' }); w.idle()
  await w.hook('Stop', { session_id:'two', prompt_id:'p2', last_assistant_message:'在' })
  assert.deepEqual(w.said(), [...after,'還在嗎','turn','在']); assert.equal(w.state('next'), 'accepted'); assert.equal(w.pause(), null)
})

test('群組排給成員的話不是本人的佇列：不變成卡片，停止後照常接著送', async t => {
  const w = await chat(t); w.x.enqueue('群組的話', { dedupeKey:'r1', origin:{ kind:'room' } })
  assert.deepEqual(w.cards(), []); assert.equal(w.state('r1'), 'pending')
  await w.hook('Interrupt', { prompt_id:'p1' }); w.idle(); await w.x.tick(); assert.deepEqual(w.typed(), ['第一句','群組的話'])
})
