import test from 'node:test'
import assert from 'node:assert/strict'
import { createRpcHost } from '../core/rpc/host.mjs'
import { registerSessionRpc } from '../core/session/rpc.mjs'
import { harness,sendRequest } from './session-fixtures/harness.mjs'

function connect(host) {
  const frames = [], c = host.connection({sendText:t => frames.push(JSON.parse(t))})
  let n = 0
  async function call(name,params,stream = false) {
    const id = String(++n)
    await c.onText(JSON.stringify({id,method:'agentSession.'+name,params,stream}))
    return frames.find(f => f.id === id)
  }
  return {call,frames,close:c.onClose}
}
test('真主機連線驗證參數、傳回寫入回條，斷線後不再推',async t => {
  const h = harness(t), host = createRpcHost(), p = {sessionId:'session-a'}, c = connect(host)
  registerSessionRpc(host,h.j)
  const snapshot = await c.call('subscribe',p,true)
  assert.equal(snapshot.result.type,'snapshot'); assert.equal(snapshot._meta.source,'real')
  const status = await c.call('subscribeStatus',null,true)
  assert.equal(status.result.sessions[0].sessionId,p.sessionId)
  await h.hook('SessionStart',{model:'live-model'})
  const history = await c.call('history',{...p,direction:'tail'})
  const req = sendRequest(p.sessionId,'rpc-send',history.result.page.fence,'從畫面說')
  assert.equal((await c.call('send',req)).result.value.submission.dispatchState,'pending')
  assert.equal((await c.call('options',p)).result.current.reportedModel,'live-model')
  assert.deepEqual((await c.call('modelCatalog',{agent:'claude',savedOnly:true})).result,{origin:'unknown'})
  // Under the operation of another call: refused before anything is done.
  for (const [name,fields] of [['cancel',{}],['respondToApproval',{itemId:'p',expectedRevision:1,optionId:'y'}],
    ['respondToQuestion',{itemId:'p',expectedRevision:1,answers:[{questionId:'q',optionIds:[],other:'not delivered'}]}],
    ['setOption',{key:'model',value:'x'}]]) {
    const r = await c.call(name,{envelope:req.envelope,...fields})
    assert.equal(r.result.refusal.code,'agent_session_operation_conflict')
  }
  assert.equal((await c.call('setTargetSelection',{envelope:req.envelope,targetSelection:null})).result.refusal.code,'structured_agent_session_unsupported')
  assert.equal((await c.call('history',{sessionId:'absent-session',direction:'tail'})).error.code,'agent_session_ownership_unknown')
  for (const [name,bad] of [['history',{...p,direction:'before'}],['subscribe',{...p,cursor:{epoch:'e',sequence:-1}}],
    ['send',{...req,body:{kind:'message',role:'assistant',blocks:[]}}],['respondToQuestion',{envelope:req.envelope,answers:[]}],
    ['modelCatalog',{agent:123}],['cancel',{}],['options',{...p,extra:1}]]) {
    assert.equal((await c.call(name,bad,name === 'subscribe')).error.code,'invalid_argument')
  }
  assert.equal(h.x.rows().length,1); assert.equal(h.x.sent.length,0)
  // A stand-in answer here lights the page's Demo data label as soon as somebody types a slash.
  const menu = await c.call('commands',p)
  assert.equal(menu._meta.source,'real'); assert.deepEqual(menu.result.commands.map(x => [x.name,x.kind]),[['clear','command']])
  assert.match(menu.result.commands[0].description,/forgets/); assert.deepEqual(snapshot.result.commands,menu.result.commands)
  // The page reads the history first and subscribes from there: what it can send has to come on that way too.
  const from = connect(host), opened = await from.call('subscribe',{...p,cursor:(await from.call('history',{...p,direction:'tail'})).result.page.liveCursor},true)
  assert.equal(opened.result.type,'batch'); assert.deepEqual(opened.result.commands,menu.result.commands); from.close()
  assert.equal((await c.call('commands',{...p,extra:1})).error.code,'invalid_argument')
  assert.equal((await c.call('commands',{sessionId:'absent-session'})).error.code,'agent_session_ownership_unknown')
  assert.deepEqual((await c.call('hold',{...p,holderId:'pane'})).result,{held:true})
  assert.equal((await c.call('hold',p)).error.code,'invalid_argument')
  assert.deepEqual((await c.call('handoffStatus',p)).result,{owner:'native',direction:null,phase:'idle',stage:null,operationId:null})
  assert.equal((await c.call('handoffStatus',{sessionId:'absent-session'})).error.code,'agent_session_identity_required')
  c.close(); const count = c.frames.length; await h.x.tick(); assert.equal(c.frames.length,count)
})

test('只註冊有真實能力的二十一個名字',() => {
  const methods = [],streams = []
  registerSessionRpc({method:n => methods.push(n),stream:n => streams.push(n)},{})
  assert.deepEqual(methods.sort(),['cancel','commands','handoffStatus','history','hold','item','modelCatalog','options','queuedMessageDelete','queuedMessageEditHold','queuedMessageUpdate','queuedMessagesResume','release','respondToApproval','respondToQuestion','send','setOption','setTargetSelection','takeAgain'].map(n => 'agentSession.'+n))
  assert.deepEqual(streams,['agentSession.subscribe','agentSession.subscribeStatus'])
})
