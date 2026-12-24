import { RpcError } from '../rpc/host.mjs'
import { coreParams as P,wire } from './lib/session-lib.generated.mjs'

// Read schemas, those of a queued message's edit and the structured question schema are not exported by the generated subset.
// Use its session identifiers, numeric bounds, envelope and provider vocabulary wherever possible.
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x)
const keys = (x,allowed) => obj(x) && Object.keys(x).every(k => allowed.includes(k))
const text = (x,max = 512) => typeof x === 'string' && x.length > 0 && x.length <= max && x === x.trim()
const nat = n => Number.isSafeInteger(n) && n >= 0
const opt = (x,p) => x === undefined || p(x)
const schema = s => p => s.safeParse(p).success
const sid = id => schema(P.OptionsParams)({sessionId:id})
const pos = c => keys(c,['epoch','sequence']) && text(c.epoch) && nat(c.sequence)
const history = p => keys(p,['sessionId','direction','cursor','limit','fromSequence']) && sid(p.sessionId)
  && wire.AGENT_SESSION_HISTORY_DIRECTIONS.includes(p.direction) && opt(p.cursor,pos) && (p.direction === 'tail' || !!p.cursor)
  && opt(p.limit,n => nat(n) && n > 0 && n <= wire.AGENT_SESSION_HISTORY_MAX_LIMIT)
  && opt(p.fromSequence,n => nat(n) && n > 0 && p.direction === 'before' && n < p.cursor.sequence)
function capabilities(c) {
  return obj(c) && ['textAppend','toolOutputAppend','promptSuggestions'].every(k => opt(c[k],n => n === 1))
    && opt(c.liveTextViewer,v => obj(v) && typeof v.id === 'string' && v.id.length >= 16 && v.id.length <= 64
      && typeof v.shown === 'boolean' && nat(v.seq))
}
const subscribe = p => keys(p,['sessionId','cursor','capabilities']) && sid(p.sessionId) && opt(p.cursor,pos) && opt(p.capabilities,capabilities)
const item = p => keys(p,['sessionId','itemId']) && sid(p.sessionId) && typeof p.itemId === 'string' && p.itemId.length > 0 && p.itemId.length <= 4096
const hold = p => keys(p,['sessionId','holderId']) && sid(p.sessionId) && text(p.holderId)
const commands = p => keys(p,['sessionId','pickedAgent']) && sid(p.sessionId) && opt(p.pickedAgent,obj)
const catalog = p => keys(p,['agent','sessionId','worktree','waitForListing','savedOnly','relist','selectedModel'])
  && schema(P.StructuredAgent)(p.agent) && opt(p.sessionId,sid) && opt(p.worktree,text) && opt(p.selectedModel,text)
  && opt(p.waitForListing,x => typeof x === 'boolean') && opt(p.savedOnly,x => typeof x === 'boolean') && opt(p.relist,x => x === true)
function question(p) {
  if (!keys(p,['envelope','itemId','expectedRevision','optionId','answers'])) return false
  if (p.answers === undefined) return schema(P.RespondParams)(p)
  const {answers,...rest} = p
  return p.optionId === undefined && schema(P.RespondParams)({...rest,optionId:'validation'}) && Array.isArray(answers)
    && answers.length > 0 && answers.length <= 4 && Buffer.byteLength(JSON.stringify(answers)) <= 262144
    && answers.every(a => keys(a,['questionId','optionIds','other','attachments'])
      && typeof a.questionId === 'string' && a.questionId.length > 0 && a.questionId.length <= 1024
      && Array.isArray(a.optionIds) && a.optionIds.length <= 64 && a.optionIds.every(x => text(x,1024))
      && opt(a.other,x => typeof x === 'string' && Buffer.byteLength(x) <= 65536)
      && opt(a.attachments,x => Array.isArray(x) && x.length > 0 && x.length <= 10
        && x.every(path => typeof path === 'string' && path.length > 0 && path.length <= 4096)))
}
const sha = x => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)
const one = p => schema(P.QueuedMessageActionParams)({envelope:p.envelope,messageId:p.messageId})
// Pictures and skills pass here and are refused with the reason further in.
const queuedUpdate = p => keys(p,['envelope','messageId','expectedBodyFingerprint','text','images','skills']) && one(p)
  && sha(p.expectedBodyFingerprint) && typeof p.text === 'string' && Buffer.byteLength(p.text) <= 262144
  && opt(p.images,Array.isArray) && opt(p.skills,Array.isArray)
const queuedHold = p => keys(p,['sessionId','messageId','editId','action','expectedBodyFingerprint']) && sid(p.sessionId)
  && text(p.messageId) && text(p.editId) && (p.action === 'acquire' ? sha(p.expectedBodyFingerprint)
    : ['renew','release'].includes(p.action) && p.expectedBodyFingerprint === undefined)
export function registerSessionRpc(host,sessions) {
  const checked = (valid,run) => (p,...args) => {
    if (!valid(p)) throw new RpcError('invalid_argument','Invalid session parameters')
    try { return run(p,...args) } catch (err) {
      if (['agent_session_ownership_unknown','agent_session_identity_required'].includes(err?.code)) throw new RpcError(err.code,err.code)
      if (err?.code === 'transcript_gone') throw new RpcError('invalid_argument',err.message)
      throw err
    }
  }
  for (const [name,valid] of Object.entries({history,options:schema(P.OptionsParams),modelCatalog:catalog,send:schema(P.SendParams),item,takeAgain:item,
    handoffStatus:schema(P.OptionsParams),commands}))
    host.method('agentSession.'+name,checked(valid,p => sessions[name](p)))
  // What the original host answers too: watching a chat holds nothing, its CLI runs without a viewer.
  host.method('agentSession.release',checked(hold,() => ({released:true})))
  host.method('agentSession.hold',checked(hold,() => ({held:true})))
  for (const [name,valid] of Object.entries({cancel:schema(P.CancelParams),respondToApproval:schema(P.RespondParams),
    respondToQuestion:question,setOption:schema(P.SetOptionParams),queuedMessageDelete:schema(P.QueuedMessageActionParams),
    queuedMessageUpdate:queuedUpdate,queuedMessageEditHold:queuedHold,queuedMessagesResume:schema(P.QueuedMessagesResumeParams)}))
    host.method('agentSession.'+name,checked(valid,p => sessions[name](p)))
  host.method('agentSession.setTargetSelection',checked(schema(P.SetTargetSelectionParams),() => sessions.refuse('setTargetSelection')))
  for (const [name,valid] of [['subscribe',subscribe],['subscribeStatus',p => p == null || keys(p,[])]])
    host.stream('agentSession.'+name,checked(valid,(p,ctx,emit) => {
      if (ctx.signal?.aborted) return () => {}
      const stop = sessions[name](p,e => e.type === 'end' ? emit.end() : emit.result(e))
      ctx.signal?.addEventListener('abort',stop,{once:true})
      if (ctx.signal?.aborted) stop()
      return () => { ctx.signal?.removeEventListener('abort',stop); stop() }
    }))
}
