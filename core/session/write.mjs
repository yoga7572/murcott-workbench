import { coreParams,mutation,refusals,typedLine } from './lib/session-lib.generated.mjs'

const terminal = '請到這位成員的終端分頁處理。'
export const no = (code,text,reason) => ({ok:false,refusal:reason
  ? refusals.refuse(code,{reason},text+' '+terminal) : refusals.refuseUnclassified(code,text+' '+terminal)})
// The CLI takes a line that begins with a slash for a command, and the chat sends none but /clear. The page
// says the same before it asks. Null where every one of these texts may be typed.
export const terminalOnly = (...texts) => texts.every(t => typedLine.structuredAgentSessionTerminalCommand(t) === null) ? null
  : {ok:false,refusal:refusals.refuseUnclassified('agent_session_operation_invalid','以 / 開頭的話 CLI 會當成指令。聊天頁只送得了 /clear，其他指令請到旁邊的終端分頁打；如果這不是指令，換個開頭再送。')}
export const unsupported = text => no('structured_agent_session_unsupported',text)

export function createWrites({store,seatFor,chatOf,driver,sync,gone,attachments}) {
  const q = store.q
  store.db.exec(`CREATE TABLE IF NOT EXISTS operations(sid TEXT, op TEXT, fingerprint TEXT NOT NULL,
    seat TEXT NOT NULL, result TEXT, PRIMARY KEY(sid,op)) STRICT`)
  const read = (id,op) => q('SELECT * FROM operations WHERE sid=? AND op=?').get(id,op)
  // `reopened`: this message has just had its CLI started again, and names the fence from before that.
  function send(p,reopened = false) {
    if (!coreParams.SendParams.safeParse(p).success) return no('agent_session_operation_invalid','訊息格式不符。')
    const {sessionId:id,clientOperationId:op,expectedRuntimeFence:fence,payloadFingerprint:fingerprint} = p.envelope
    const {envelope:_envelope,retryUnknown:_retry,...fields} = p
    if (mutation.structuredAgentSessionPayloadFingerprint({method:'agentSession.send',sessionId:id,fields}) !== fingerprint)
      return no('agent_session_operation_conflict','訊息與宣告的指紋不符。','fingerprintMismatch')
    sync()
    const old = read(id,op)
    if (old) {
      if (old.fingerprint !== fingerprint) return no('agent_session_operation_conflict','操作編號已用於不同內容。','operationIdReused')
      if (old.result) return {...JSON.parse(old.result),replayed:true}
      // A crash may have happened on either side of enqueue. Never repeat an unproven effect.
      return no('agent_session_operation_unknown','先前入列結果尚無憑據，沒有重送。')
    }
    const seat = seatFor(id), chat = chatOf(id), s = store.get(id)
    // Between ending a terminal and matching the new CLI's session id, neither seat can safely
    // accept a new delivery. Existing operations were replayed above.
    const absent = !seat || gone(seat) || !!chat && !chat.live()
    if (absent && (!chat || !s || reopened)) return no('agent_session_ownership_unknown',seat ? '席位已結束或終端已離開。' : '沒有這個會話的席位。','noLiveOwner')
    if (chat?.modelRestart || fence !== s.fence && !reopened) return no('agent_session_checkpoint_stale','畫面上的席位已過期，請重新連線。','fenceStale')
    const pictures = p.body.blocks.filter(b => b.type === 'image-ref')
    if (p.body.skills || p.body.blocks.some(b => b.type !== 'text' && b.type !== 'image-ref') ||
        Object.keys(fields).some(k => k !== 'delivery' && k !== 'body'))
      return unsupported('這個席位只接受文字和圖片，不會套用技能或模型設定。')
    const words = p.body.blocks.flatMap(b => b.type === 'text' ? [b.text] : []).join('\n')
    if (pictures.some(b => !attachments?.holds(b.path)))
      return no('agent_session_operation_invalid','這張圖片不在主機的附件夾裡，或已經不在了；請重新貼上。')
    const text = pictures.length ? attachments.join(pictures.map(b => b.path),words) : words
    if (!text.trim() || /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/u.test(text))
      return no('agent_session_operation_invalid','無法送出空白或含終端控制字元的訊息。')
    const command = terminalOnly(words,text)
    if (command) return command
    if (store.receipt(s,op)) return no('agent_session_operation_conflict','此訊息編號已有發送紀錄。','operationIdReused')
    // Nothing is written down before the CLI is there: the same operation asked again meanwhile waits
    // for the same start, and whichever comes back first is the one that is queued.
    if (absent) return Promise.resolve().then(() => chat.reopen()).then(() => send(p,true),
      () => no('agent_session_owner_restart_failed','這位成員的 CLI 沒有重新開起來，訊息沒有送出。'))
    // Pin route before crossing the two databases. Only the matching durable outbox row
    // settles this intent; no terminal call occurs here, including on retries.
    q('INSERT INTO operations VALUES(?,?,?,?,NULL)').run(id,op,fingerprint,seat.id)
    const payloadFingerprint = mutation.structuredAgentSessionPayloadFingerprint({
      method:'agentSession.send',sessionId:id,fields:{body:p.body}
    })
    const ready = driver.ready(seat.id)
    try {
      driver.enqueue(seat.id,text,{dedupeKey:JSON.stringify(['session',id,op]),
        origin:{kind:'session',sessionId:id,clientMessageId:op,payloadFingerprint,fence:s.fence,
          // Not typed at once: the person sees it wait, and can change or delete it until it is.
          ...(ready ? {} : {held:true})}})
    } catch { /* do not convert uncertainty into a definitive rejection */ }
    sync()
    const saved = read(id,op).result
    return saved ? JSON.parse(saved) : no('agent_session_operation_unknown','無法確認是否已入列；沒有重送。')
  }
  // `row`: the receipt of a message, or of one that waits, `queued`.
  function admitted(s,b,row,queued = null) {
    if (b.origin?.kind !== 'session' || b.origin.sessionId !== s.id ||
        b.dedupeKey !== JSON.stringify(['session',s.id,row.clientMessageId])) return
    const result = {ok:true,replayed:false,fence:row.fence,cursor:{epoch:s.epoch,sequence:s.head},
      value:{clientMessageId:row.clientMessageId,...(queued ? {queued} : {submission:row})}}
    q('UPDATE operations SET result=? WHERE sid=? AND op=? AND seat=? AND result IS NULL')
      .run(JSON.stringify(result),s.id,row.clientMessageId,b.seatId)
  }
  const labels = {setTargetSelection:'主機不會切換 CLI 或模型。'}
  const refuse = name => unsupported(labels[name] ?? '此操作不受支援。')
  return {send:p => send(p),admitted,refuse}
}
