// What the person does to a CLI from its chat besides speaking to it: answer a card, stop it, change its
// permission mode. Every one of these is one press by the person. Nothing is answered for them, and what
// was not done is said to be not done.
import { mutation } from './lib/session-lib.generated.mjs'
import { answersFor } from '../seat/asks.mjs'
import { no,unsupported } from './write.mjs'

const OVER = () => no('agent_session_already_resolved','這張卡片已經有結果了。')
const WHY = {over:OVER,terminal:() => no('agent_session_operation_invalid','CLI 已不在這張卡片上等，改在終端裡問。'),
  unfit:() => no('agent_session_operation_invalid','這個答案不適用於這張卡片。')}

// The page words this itself, from `oldTabKept`.
const KEPT = '原本的終端分頁還有程式在跑，所以留著沒關；CLI 已在旁邊的新分頁重新開好。'

export function createAnswers({store,seatFor,chatOf,driver,sync,gone,permissionOf,clock,takesAgain}) {
  const q = store.q
  // One press, one effect: the same operation asked again gets the first answer and does nothing. The
  // effect returns the value to report, or a refusal, or a promise of either.
  // `absent`: the press means something while the CLI is gone too.
  function once(p,method,effect,{absent = method === 'agentSession.setOption'} = {}) {
    const {sessionId:id,clientOperationId:op,expectedRuntimeFence:fence,payloadFingerprint:fingerprint} = p.envelope
    const {envelope:_envelope,...fields} = p
    if (mutation.structuredAgentSessionPayloadFingerprint({method,sessionId:id,fields}) !== fingerprint)
      return no('agent_session_operation_conflict','內容與宣告的指紋不符。','fingerprintMismatch')
    sync()
    const old = q('SELECT * FROM operations WHERE sid=? AND op=?').get(id,op)
    if (old) {
      if (old.fingerprint !== fingerprint) return no('agent_session_operation_conflict','操作編號已用於不同內容。','operationIdReused')
      return old.result ? {...JSON.parse(old.result),replayed:true} : no('agent_session_operation_unknown','先前這次操作還沒有結果，沒有重做。')
    }
    const seat = seatFor(id), s = store.get(id)
    if (!s || (!seat || gone(seat)) && !absent)
      return no('agent_session_ownership_unknown',seat ? '席位已結束或終端已離開。' : '沒有這個會話的席位。','noLiveOwner')
    if (fence !== s.fence) return no('agent_session_checkpoint_stale','畫面上的席位已過期，請重新連線。','fenceStale')
    q('INSERT INTO operations VALUES(?,?,?,?,NULL)').run(id,op,fingerprint,seat?.id ?? '')
    const finish = value => {
      sync()
      const now = store.get(id), result = value?.ok === false ? value
        : {ok:true,replayed:false,fence:now.fence,cursor:{epoch:now.epoch,sequence:now.head},value:typeof value === 'function' ? value(now) : value}
      q('UPDATE operations SET result=? WHERE sid=? AND op=?').run(JSON.stringify(result),id,op)
      return result
    }
    const done = effect(s,seat)
    return typeof done?.then === 'function' ? done.then(finish) : finish(done)
  }
  function pending(s,itemId,revision) {
    const row = store.entry(s,itemId)
    if (!row?.body.resolution) return {refusal:no('agent_session_operation_invalid','沒有這張卡片。')}
    if (row.body.resolution.state !== 'pending') return {refusal:OVER()}
    if (row.revision !== revision) return {refusal:no('agent_session_item_revision_stale','卡片剛才更新過，請看過再按一次。')}
    return {row,ask:s.asks?.[itemId] ?? null}
  }
  const settled = itemId => s => { const row = store.entry(s,itemId); return {itemId,revision:row.revision,resolution:row.body.resolution} }
  function reply(p,seat,ask,answer) {
    const done = driver.answer(ask,answer)
    return done.ok ? settled(p.itemId) : WHY[done.why]()
  }
  function respondToApproval(p) {
    return once(p,'agentSession.respondTo:approval',(s,seat) => {
      const {refusal,row,ask} = pending(s,p.itemId,p.expectedRevision)
      if (refusal) return refusal
      if (row.body.kind !== 'approval' || !row.body.options.some(o => o.id === p.optionId)) return WHY.unfit()
      return ask ? reply(p,seat,ask,{kind:p.optionId,...(p.optionId === 'deny' && p.feedback ? {feedback:p.feedback} : {})}) : OVER()
    })
  }
  function respondToQuestion(p) {
    return once(p,'agentSession.respondTo:question',(s,seat) => {
      const {refusal,row,ask} = pending(s,p.itemId,p.expectedRevision)
      if (refusal) return refusal
      if (row.body.kind !== 'question' || !ask) return WHY.unfit()
      const given = p.answers ?? [{questionId:row.body.questions[0].id,optionIds:[p.optionId]}]
      if (given.some(a => a.attachments?.length)) return unsupported('提問的答案只收文字，不能附檔案。')
      const answers = answersFor(driver.ask(ask).input,given)
      return answers ? reply(p,seat,ask,{kind:'answers',answers,given}) : WHY.unfit()
    })
  }
  // Without `prompt`: the stop button. With it: the ✕ of that card, which refuses it and ends the turn.
  function cancel(p) {
    return once(p,'agentSession.cancel',(s,seat) => {
      if (p.scope || p.taskId) return unsupported('還不能從聊天頁停止背景工作。')
      if (p.prompt) {
        const {refusal,ask} = pending(s,p.prompt.itemId,p.prompt.expectedRevision)
        if (refusal) return refusal
        const done = driver.answer(ask,{kind:'dismiss'})
        if (done.ok) return {...(p.turnId ? {turnId:p.turnId} : {}),cancelled:true}
        if (done.why !== 'terminal') return WHY[done.why]()
        // Nobody waits on the card any more; the question stands in the terminal, and Esc is its ✕.
      } else if (p.turnId && p.turnId !== s.turn) return {turnId:p.turnId,cancelled:false}
      return driver.stop(seat.id).then(({outcome}) => {
        const at = p.turnId ? {turnId:p.turnId} : {}
        if (['stopped','exited'].includes(outcome)) return {...at,cancelled:true}
        if (outcome === 'nothing') return {...at,cancelled:false}
        return no('agent_session_operation_unknown',outcome === 'failed' ? '停止鍵沒有送到終端。' : '停止鍵已送出，但 CLI 還沒有停下來。')
      })
    })
  }
  function setOption(p) {
    return once(p,'agentSession.setOption',s => {
      if (p.key !== 'permissionMode') return unsupported('主機還不能在對話中途變更這個設定。')
      const picked = permissionOf(s.id)
      if (!picked?.change) return unsupported(picked?.why ?? '這個會話的許可模式不能從這裡變更。')
      const value = {key:p.key,value:p.value}
      return Promise.resolve().then(() => picked.change(p.value)).then(() => value,
        e => no('agent_session_operation_invalid',e?.code === 'invalid_argument' ? e.message : '許可模式沒有換成。'))
    })
  }
  // The button of the row that says why the seat stopped. The seat takes the next message again. It sends
  // nothing, ever: the last message is not sent once more, and the cards that wait stay cards, paused.
  // Pressed twice, it does nothing the second time.
  const pressing = new Map()
  function takeAgain({sessionId:id,itemId}) {
    const key = JSON.stringify([id,itemId])
    if (!pressing.has(key)) pressing.set(key,letGo(id,itemId).finally(() => pressing.delete(key)))
    return pressing.get(key)
  }
  async function letGo(id,itemId) {
    const over = () => store.get(id).stop?.key !== itemId
    sync()
    const s = store.get(id)
    if (!s || !store.entry(s,itemId)?.body.seatStop) return no('agent_session_operation_invalid','沒有這一列。')
    return over() ? {ok:true} : await awake(id,{over}) ?? {ok:true}
  }
  // The seat that has taken the conversation over had nothing wrong with it, so it is not from the seat that
  // the row learns that the person saw to the failure.
  function seenTo(id,row) {
    if (!row || store.get(id).stop?.key !== row) return
    store.tx(() => { const s = store.get(id); takesAgain(s,clock()); store.save(s) })
    sync()
  }
  // Have the seat of a conversation take lines again, whatever stopped it. A CLI that is gone is started
  // again, going on with its conversation. Types nothing and leaves the cards paused. Null once it does,
  // or the refusal. `over`: whether what stopped it has passed while the terminal was looked at.
  // `goesOn`: the person asked for what waits to be sent after this. `reopens`: told just before a CLI is
  // started again.
  async function awake(id,{over = () => false,goesOn = false,reopens = () => {}} = {}) {
    const chat = chatOf(id), row = store.get(id).stop?.key
    let seat = seatFor(id)
    // The seat believes in its CLI until it hears otherwise, and a CLI that was killed says nothing.
    if (seat && !gone(seat) && (!chat || chat.live()) && await driver.holdsCli(seat.id) !== false) {
      sync()
      if (over()) return null
      seat = seatFor(id)
      if (seat && !gone(seat)) { driver.takeAgain(seat.id,{goesOn}); sync(); seenTo(id,row); return null }
    }
    if (!chat) return no('agent_session_ownership_unknown','席位已結束或終端已離開。','noLiveOwner')
    let kept
    reopens()
    try { ({kept} = await chat.reopen() ?? {}) }
    catch { return no('agent_session_owner_restart_failed','這位成員的 CLI 沒有重新開起來。') }
    sync(); seenTo(id,row)
    if (kept) {
      store.tx(() => {
        const now = store.get(id), body = row && store.entry(now,row)?.body
        if (body?.seatStop) store.set(now,row,{...body,text:body.text+KEPT,seatStop:{...body.seatStop,oldTabKept:true}},clock())
        else store.set(now,JSON.stringify([now.seat,'kept']),{kind:'status',text:KEPT},clock())
        store.save(now)
      })
      sync()
    }
    return null
  }
  return {once,awake,respondToApproval,respondToQuestion,cancel,setOption,takeAgain}
}
