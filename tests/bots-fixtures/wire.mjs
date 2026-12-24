import assert from 'node:assert/strict'
import { createRpcHost } from '../../core/rpc/host.mjs'
import { createClientEvents } from '../../core/rpc/client-events.mjs'

export function ownerWire() {
  const host = createRpcHost({runtimeId:'owner'})
  const events = createClientEvents(); events.register(host)
  const frames = []
  const wire = host.connection({sendText: text => frames.push(JSON.parse(text))})
  let seq = 0
  async function send(method, params) {
    const id = String(++seq); frames.length = 0
    await wire.onText(JSON.stringify({id,method,params}))
    const reply = frames.at(-1)
    assert.equal(reply?.id,id,'response must follow all change notifications')
    if (reply.ok) assert.equal(reply._meta.source,'real')
    return reply
  }
  async function ok(method,params) {
    const r = await send(method,params); assert.equal(r.ok,true,JSON.stringify(r.error))
    return r.result
  }
  return { host, emit: events.emit, close: wire.onClose, send, ok,
    async subscribe() {
      await wire.onText(JSON.stringify({id:'events',method:'runtime.clientEvents.subscribe',stream:true}))
      assert.equal(frames.at(-1).result.type,'ready')
    },
    notices: () => frames.filter(f => f.id === 'events').map(f => f.result)
  }
}
