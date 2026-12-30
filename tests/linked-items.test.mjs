import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { boardChannel, connectItems } from '../core/items/channel.mjs'
import { fixture } from './bots-fixtures/catalog.mjs'
import { openItems } from '../core/items/service.mjs'
import { linkedItems } from '../core/items/linked.mjs'
import { itemMethods } from '../core/items/rpc.mjs'
import { itemSchema } from '../core/items/lib/items-lib.generated.mjs'

test('two authors, one question: replay is harmless, status is not consent, a saved answer returns once', async t => {
  const bots = fixture(t).open()
  const service = openItems({ path:':memory:', bots, emit() {} })
  t.after(() => service.dispose())
  const parent = new EventEmitter(), close = linkedItems(service, bots, parent)
  t.after(close)
  const uid = '12345678-cafe-4000-8000-ffeeddccbbaa', channel = 'linked-items'
  const card = { uid, title:'Check', description:'Request', doneMeans:'Read it back', revision:'first',
    creator:{ name:'One', agent:'codex', session:'a' }, reviewer:{ name:'Two', agent:'claude', session:'b' },
    messages:['a','b'].map(session => ({ session, id:session, text:session, at:'2026-01-01T12:00:00Z' })),
    question:'Keep it?', options:[{ label:'Keep' },{ label:'Return' }] }
  const receive = (extra = {}) => parent.emit('message',{ channel, cards:[card], ...extra })
  receive()
  receive()
  const methods = itemMethods(service, bots)
  const botId = bots.list().find(bot => bot.name === 'Two').id
  const linked = bots.list().filter(bot => ['One', 'Two'].includes(bot.name))
  assert.equal(new Set(linked.map(bot => bot.avatar)).size, 2)
  assert.ok(linked.every(bot => bot.avatar?.startsWith('f:')))
  const show = async () => itemSchema.BotItemShowReadSchema.parse(await methods['bots.items.owner.show']({ botId, item:uid }))
  const first = await show()
  assert.equal(first.item.status,'needs_you')
  assert.equal(first.item.madeBy.name,'One')
  assert.equal(first.events.filter(e => e.kind === 'commented').length,3)
  assert.equal(new Set(first.events.filter(e => e.kind === 'commented').map(e => e.actor.botId)).size,2)
  close()
  const stop = linkedItems(service, bots, parent)
  t.after(stop)
  receive()
  assert.equal(service.isLinked(uid), true)
  assert.equal(bots.list().length, 2)
  assert.deepEqual((await show()).events, first.events)
  const answer = methods['bots.items.owner.comment']
  const input = { botId, item:uid, text:'Keep', questionId:first.item.question.eventId }
  await assert.rejects(answer({ ...input, botId:first.item.madeBy.botId }))
  await assert.rejects(answer({ ...input, questionId:'e9999' }))
  await assert.rejects(methods['bots.items.owner.status']({ botId, items:[uid], status:'done' }))
  parent.send = ({request}) => receive({ request, status:'cancelled' })
  await assert.rejects(answer(input),/Cancelled/)
  assert.equal((await show()).item.status,'needs_you')
  parent.send = ({request}) => {
    card.decision = { text:'Keep', id:'one-reply', at:'2026-01-01T12:03:00Z' }
    receive({ request, status:'saved' })
  }
  await answer(input)
  receive()
  await assert.rejects(answer(input))
  card.receipt = 'Receipt 123'
  receive()
  const last = await show()
  assert.match(last.item.doneMeans, /Receipt 123/)
  assert.equal(JSON.stringify(last.events).includes('Receipt 123'), false)
  stop()
  t.after(linkedItems(service, bots, parent))
  receive()
  assert.equal(service.isLinked(uid), true)
  assert.equal(bots.list().length, 2)
  assert.deepEqual((await show()).events, last.events)
  assert.equal((await show()).item.status, 'working')
  assert.equal(last.item.status,'working')
  assert.equal(last.events.filter(e => e.actor.kind === 'owner' && e.kind === 'commented').length,1)
})

test('the dialog precedes the RPC and a confirmation only covers one exact answer', { timeout: 5000 }, async t => {
  const directory = mkdtempSync(join(tmpdir(), 'link-'))
  t.after(() => rmSync(directory, { recursive:true, force:true }))
  const child = new EventEmitter(), calls = []
  const card = { uid:'one', title:'Check', revision:'1', question:'Keep it?' }
  const source = await boardChannel({ directory, board:{
    sync: () => [card],
    decide: input => { calls.push(input); return { status:'saved', cards:[card] } }
  } })
  t.after(source.close)
  child.connected = true
  let reply
  child.send = msg => { if (msg.request) reply(msg.status) }
  const ask = (permit, text = 'Keep', revision = '1') => new Promise(resolve => {
    reply = resolve
    child.emit('message', { channel:'linked-items', request:'one', uid:card.uid, revision, text, permit })
  })
  const opened = Promise.withResolvers(), proceed = Promise.withResolvers()
  const confirm = connectItems(child, source.config, detail => {
    opened.resolve(detail)
    return proceed.promise
  })
  t.after(() => child.emit('exit'))
  const pending = confirm({ uid:card.uid, text:'Keep' })
  assert.match(await opened.promise, /Keep it\?\n\nKeep$/)
  assert.equal(await ask('none'), 'stale')
  assert.equal(calls.length, 0)
  proceed.resolve(true)
  const permit = await pending
  assert.equal(await ask(permit, 'Return'), 'stale')
  assert.equal(await ask(permit, 'Keep', '2'), 'stale')
  assert.equal(await ask(permit), 'saved')
  assert.equal(await ask(permit), 'stale')
  assert.deepEqual(calls, [{ uid:card.uid, revision:'1', text:'Keep' }])
})

test('cancelling a reply cannot generate a permit or post the answer', async t => {
  const directory = mkdtempSync(join(tmpdir(), 'link-'))
  t.after(() => rmSync(directory, { recursive:true, force:true }))
  const child = new EventEmitter()
  const card = { uid:'one', title:'Check', revision:'1', question:'Keep it?' }
  const source = await boardChannel({ directory, board:{
    sync: () => [card], decide: () => assert.fail('unexpected reply')
  } })
  t.after(source.close)
  child.connected = true
  child.send = () => {}
  t.after(() => child.emit('exit'))
  const confirm = connectItems(child, source.config, async () => false)
  assert.equal(await confirm({ uid:card.uid, text:'Keep' }), false)
})
