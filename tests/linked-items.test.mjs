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

const linkedUid = n => `12345678-cafe-4000-8000-${String(n).padStart(12, '0')}`
const linkedCard = n => ({
  uid: linkedUid(n), title: 'Question ' + n, description:'Request', doneMeans:'Read it back',
  revision:'1', creator:{ name:'One', agent:'codex', session:'a' },
  reviewer:{ name:'Two', agent:'claude', session:'b' }, messages:[],
  question:'Keep it? ' + n, options:[{ label:'Keep' },{ label:'Return' }]
})
const reference = (n = 1) => ({
  id:'R-' + n, source:'decisions.md:' + n,
  answer:{ source:'answer.md:' + n, sourceQuestion:'questions.md:' + n,
    quote:'Keep the original wording.\nNo further action.', context:'Historical answer' }
})
async function linkedWire(t) {
  const { ownerWire } = await import('./bots-fixtures/wire.mjs')
  const { registerBotsRpc } = await import('../core/bots/rpc.mjs')
  const wire = ownerWire(), f = fixture(t, { emit:wire.emit }), bots = f.open()
  const service = openItems({ path:join(f.dir,'items.sqlite'), bots, emit:wire.emit })
  t.after(() => service.dispose())
  t.after(wire.close)
  registerBotsRpc(wire.host, bots, { items:service })
  await wire.subscribe()
  const parent = new EventEmitter()
  let close = linkedItems(service,bots,parent)
  t.after(() => close())
  const send = (cards, status = 'ready') => parent.emit('message', { channel:'linked-items', status, cards })
  const botId = () => bots.list().find(bot => bot.name === 'Two').id
  const ok = (method, params = {}) => wire.ok('bots.items.owner.' + method, { botId:botId(), ...params })
  const show = uid => ok('show',{ item:uid })
  const counts = async () => (await wire.ok('bots.list')).needsYou
  return { wire, service, bots, parent, send, botId, ok, show, counts,
    restart() { close(); close = linkedItems(service,bots,parent) } }
}

test('a single attributable source answer is a waiting projection, not a new answer or event', async t => {
  const s = await linkedWire(t), card = linkedCard(1), ref = reference()
  s.send([card])
  const before = await s.show(card.uid)
  const raw = s.service.store().get(card.uid)
  assert.equal(before.item.status,'needs_you')
  assert.equal((await s.counts())[s.botId()],1)
  card.references = [ref]
  s.send([card])
  const shown = itemSchema.BotItemShowReadSchema.parse(await s.show(card.uid))
  assert.equal(shown.item.status,'waiting')
  assert.equal(shown.item.question,null)
  assert.equal('waitingAsk' in shown.item,false)
  for (const value of [ref.id, ref.source, ref.answer.source, ref.answer.sourceQuestion, ref.answer.quote, ref.answer.context])
    assert.ok(shown.item.wait.text.includes(value),value)
  assert.deepEqual(shown.events,before.events)
  assert.deepEqual(s.service.store().get(card.uid),raw)
  for (const params of [{},{ uids:[card.uid] },{ chatId:shown.item.chat.id },{ summary:true }]) {
    const list = await s.ok('list',params)
    assert.equal(list.items[0].status,'waiting')
    assert.deepEqual(list.counts,{ waiting:1 })
  }
  for (const params of [{ needsYouOnly:true },{ needsYouOnly:true,uids:[card.uid] }])
    assert.deepEqual((await s.ok('list',params)).items,[])
  assert.deepEqual(await s.counts(),{})
  assert.deepEqual((await s.wire.ok('bots.list')).needsYouOthersLast,{})
  const local = s.service.add(shown.item.madeBy.botId,{ title:'Unlinked local question' })
  s.service.set(local.uid,{ status:'needs_you',comment:'Local choice' })
  assert.deepEqual(await s.counts(),{ [shown.item.madeBy.botId]:1 })
  s.parent.send = () => assert.fail('reference must not write back')
  const rejected = await s.wire.send('bots.items.owner.comment', { botId:s.botId(), item:card.uid,
    text:'Another answer', questionId:before.item.question.eventId })
  assert.equal(rejected.ok,false)
  assert.equal(rejected.error.code,'item_changed')
  assert.deepEqual((await s.show(card.uid)).events,before.events)
})

test('invalid, conflicting, withdrawn and cross-question reference snapshots stay needs-you', async t => {
  const s = await linkedWire(t), card = linkedCard(1), other = linkedCard(2), ref = reference()
  s.send([card,other])
  const before = await s.show(card.uid)
  const malformed = [
    undefined, null, [], {}, [{...ref, id:''}], [{...ref, source:' '}],
    [{...ref, answer:null}], [{...ref, answer:{...ref.answer, source:''}}],
    [{...ref, answer:{...ref.answer, sourceQuestion:''}}],
    [{...ref, answer:{...ref.answer, sourceQuestion:card.question}}],
    [{...ref, answer:{...ref.answer, quote:'  '}}],
    [ref,reference(2)], [ref,{...ref, answer:{...ref.answer, quote:'Conflicting answer'}}],
    [{...ref, revoked:true}]
  ]
  for (const references of malformed) {
    card.references = references
    s.send([card,other])
    assert.equal((await s.show(card.uid)).item.status,'needs_you',JSON.stringify(references))
    assert.equal((await s.counts())[s.botId()],2)
  }
  card.references = [ref]
  other.references = [ref]
  s.send([card,other])
  assert.equal((await s.show(card.uid)).item.status,'needs_you')
  assert.equal((await s.show(other.uid)).item.status,'needs_you')
  assert.equal((await s.counts())[s.botId()],2)
  // Different IDs still conflict if the original-question location is claimed twice.
  other.references = [{...reference(2),answer:{...reference(2).answer,sourceQuestion:ref.answer.sourceQuestion}}]
  s.send([card,other])
  assert.equal((await s.counts())[s.botId()],2)
  other.references = [reference(2)]
  // Identical documentary rows are one unique reference, not two answers.
  card.references = [ref,structuredClone(ref)]
  s.send([card,other])
  assert.deepEqual(await s.counts(),{})
  card.references = []
  s.send([card,other])
  assert.equal((await s.show(card.uid)).item.status,'needs_you')
  assert.equal((await s.show(other.uid)).item.status,'waiting')
  assert.deepEqual((await s.show(card.uid)).events,before.events)
  assert.equal((await s.counts())[s.botId()],1)
})

test('reference replay and reconnect are idempotent; counts, snooze and decision take precedence', async t => {
  const s = await linkedWire(t), card = linkedCard(1), other = linkedCard(2)
  s.send([other])
  s.send([other,card])
  const before = await s.show(card.uid), remaining = await s.show(other.uid)
  card.references = [reference()]
  s.send([card,other])
  const changed = s.wire.notices().filter(n => n.type === 'botsChanged').at(-1)
  assert.equal(changed.needsYou.counts[s.botId()],1)
  assert.equal(changed.needsYou.othersLast[s.botId()],itemsEvent(remaining.item.othersLastEventId))
  const projection = await s.show(card.uid)
  s.send([card,other])
  assert.deepEqual(s.wire.notices(),[])
  assert.deepEqual(await s.show(card.uid),projection)
  s.restart()
  assert.equal((await s.show(card.uid)).item.status,'needs_you')
  s.send([card,other])
  assert.deepEqual(await s.show(card.uid),projection)
  s.send(undefined,'offline')
  assert.equal((await s.show(card.uid)).item.status,'needs_you')
  s.send([card,other])
  assert.deepEqual(await s.show(card.uid),projection)
  await s.ok('snooze',{ items:[{ item:other.uid, othersLastEventId:remaining.item.othersLastEventId }], until:Date.now()+60_000 })
  assert.deepEqual(await s.counts(),{})
  card.decision = { id:'literal-decision', text:'Keep', at:'2026-01-01T12:03:00Z' }
  s.send([card,other])
  const direct = await s.show(card.uid)
  assert.equal(direct.item.status,'working')
  assert.equal(direct.item.wait,null)
  assert.equal(direct.events.filter(e => e.actor.kind === 'owner' && e.kind === 'commented').length,1)
  assert.ok(direct.events.length > before.events.length)
  s.send([card,other])
  s.restart()
  s.send([card,other])
  assert.deepEqual(await s.show(card.uid),direct)
})
const itemsEvent = id => Number(id.slice(1))

test('identity changes, missing cards and new connection cannot reuse a previous reference', async t => {
  const s = await linkedWire(t), card = linkedCard(1), other = linkedCard(2)
  card.references = [reference()]
  s.send([card,other])
  const original = await s.show(card.uid)
  assert.equal(original.item.status,'waiting')
  s.send([other])
  assert.equal((await s.show(card.uid)).item.status,'needs_you')
  s.send([card,other])
  s.send([{...card, question:'An unrelated question'},other])
  assert.equal((await s.show(card.uid)).item.status,'needs_you')
  assert.deepEqual((await s.show(card.uid)).events,original.events)
  s.restart()
  const result = await s.wire.send('bots.items.owner.status',{ botId:s.botId(), items:[card.uid], status:'done' })
  assert.equal(result.ok,false)
  s.send([card,other])
  assert.deepEqual(await s.show(card.uid),original)
})

test('projected status filters and counts agree even when page boundaries exclude a referenced item', async t => {
  const s = await linkedWire(t), cards = [linkedCard(1),linkedCard(2),linkedCard(3)]
  cards[0].references = [reference()]
  cards[1].references = [reference(2)]
  s.send(cards)
  const scope = { botId:s.botId(), actsForAccounts:null }
  const waiting = s.service.list({ ...scope, statuses:['waiting'], limit:1 })
  assert.equal(waiting.items.length,1)
  assert.deepEqual(waiting.counts,{ needs_you:1,waiting:2 })
  const last = waiting.items[0]
  const next = s.service.list({ ...scope, statuses:['waiting'], limit:1, cursor:{ at:last.lastActivityAt,number:last.number } })
  assert.equal(next.items.length,1)
  assert.notEqual(next.items[0].uid,last.uid)
  assert.deepEqual(next.counts,waiting.counts)
  const needs = s.service.list({ ...scope,statuses:['needs_you'],limit:1 })
  assert.deepEqual(needs.items.map(row=>row.uid),[cards[2].uid])
  assert.deepEqual(needs.counts,waiting.counts)
})

test('companion refuses a granted answer if a reference arrives before the write (isolated transport)', { timeout:5000 }, async t => {
  const child = new EventEmitter(), card = linkedCard(1)
  const calls = []
  const transport = async (_binding,action,input) => {
    calls.push({ action,input })
    if (action === 'board') return { status:'ready',cards:structuredClone([card]) }
    assert.fail('the source answer is evidence, not permission to write')
  }
  child.connected = true
  const reply = Promise.withResolvers()
  child.send = msg => { if (msg.request) reply.resolve(msg) }
  const opened = Promise.withResolvers(), proceed = Promise.withResolvers()
  const confirm = connectItems(child,'{}',() => { opened.resolve(); return proceed.promise },transport)
  t.after(() => child.emit('exit'))
  const pending = confirm({ uid:card.uid,text:'Keep' })
  await opened.promise
  card.references = [reference()]
  proceed.resolve(true)
  const permit = await pending
  child.emit('message',{ channel:'linked-items',request:'one',uid:card.uid,revision:card.revision,text:'Keep',permit })
  assert.equal((await reply.promise).status,'stale')
  await assert.rejects(confirm({ uid:card.uid,text:'Keep' }),/open question/)
  assert.ok(calls.every(c => c.action === 'board'))
})
