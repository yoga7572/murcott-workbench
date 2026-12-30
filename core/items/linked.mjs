// A desktop may attach a local item source. Neither member IDs nor answers come
// from a file chosen by a project. Only the parent window can attach a source.
// Use a fresh profile: never associate a local member solely by matching a name.
import { createHash, randomUUID } from 'node:crypto'
import { referenceAnswers } from './references.mjs'
import { BotItemError, items } from './lib/items-lib.generated.mjs'

const changed = reason => { throw new BotItemError('item_changed', reason) }
export function linkedItems(service, bots, parent) {
  const store = service.store(), people = new Map(), seen = new Map(), waiting = new Map()
  let ready = false, closed = false
  function participant(person) {
    if (!people.has(person.session)) {
      const face = person.agent === 'codex' ? { avatar:'f:squircle:keen', avatarColor:'#44777b' }
        : person.agent === 'claude' ? { avatar:'f:pebble:calm', avatarColor:'#b26a52' } : {}
      const bot = bots.create({ name: person.name, agent:person.agent, ...face })
      people.set(person.session, { kind:'bot', botId:bot.id, chatId:bots.chats.of(bot.id).sessionId })
    }
    return people.get(person.session)
  }
  const eventKey = (actor, text, at) => JSON.stringify([actor.botId, text, at])
  function restore(row, card, source) {
    if (row.source.title !== source || !row.madeBy || row.title !== card.title) changed('Different linked item.')
    function bind(person, botId, chatId) {
      if (bots.chats.of(botId).sessionId !== chatId || (people.has(person.session) &&
          people.get(person.session).botId !== botId)) changed('The linked session changed.')
      if (!people.has(person.session)) people.set(person.session, { kind:'bot', botId, chatId })
      return people.get(person.session)
    }
    const owner = bind(card.reviewer, row.ownerBotId, row.chatId)
    const maker = bind(card.creator, row.madeBy.botId, row.madeBy.chatId)
    const prior = new Set()
    let cursor = 0
    for (;;) {
      const page = store.events(card.uid, cursor, 100)
      if (!page.length) break
      for (const event of page) if (event.kind === 'commented' && event.actor.kind === 'bot' && !event.data.ask)
        prior.add(eventKey(event.actor, event.data.text, event.createdAt))
      cursor = page.at(-1).id
    }
    const ids = new Set(card.messages.filter(m => {
      const actor = people.get(m.session)
      return actor && prior.has(eventKey(actor, m.text, Date.parse(m.at)))
    }).map(m => m.id))
    const answered = card.decision && store.ownerCommentByRequest(row.uid, card.decision.id) !== null
      ? card.decision.id : null
    return { owner, maker, ids, title:card.title, question:card.question, source, ask:row.questionEvent, answered }
  }
  function apply(card) {
    const { uid, title, description, doneMeans, question, options, messages, decision } = card
    let known = seen.get(uid)
    const source = 'link-' + createHash('sha256').update(JSON.stringify([
      uid, card.creator.session, card.reviewer.session, question, options
    ])).digest('hex')
    if (!known && store.get(uid)) {
      known = restore(store.get(uid), card, source)
      seen.set(uid, known)
    }
    if (known && (known.source !== source || known.title !== title)) changed('Different linked item.')
    if (!known) {
      const maker = participant(card.creator), owner = participant(card.reviewer)
      if (maker === owner) changed('The two members must be different.')
      const created = Math.min(Date.now(), ...messages.map(m => Date.parse(m.at)),
        decision ? Date.parse(decision.at) : Infinity) - 1
      store.add({ uid, ownerBotId:owner.botId, chatId:owner.chatId,
        madeBy:{ botId:maker.botId, chatId:maker.chatId }, source:{ kind:'chat', title:source },
        title, description, doneMeans, links:[], status:'working' }, maker, created)
      known = { owner, maker, ids:new Set(), question, title, source }
      seen.set(uid,known)
    }
    let dirty = false
    const add = message => {
      if (known.ids.has(message.id)) return
      const actor = people.get(message.session)
      if (actor !== known.owner && actor !== known.maker) changed('Unknown author.')
      store.comment(uid, message.text, actor, [], Date.parse(message.at))
      known.ids.add(message.id)
      dirty = true
    }
    const answeredAt = decision ? Date.parse(decision.at) : Infinity
    for (const message of messages) if (Date.parse(message.at) < answeredAt) add(message)
    if (!known.ask && !known.answered) {
      store.set(uid, { status:'needs_you', ask:{ questions:[{ prompt:question, options }] } },
        known.owner, Math.min(Date.now(), answeredAt - 1))
      known.ask = store.get(uid).questionEvent
      dirty = true
    }
    if (decision && !known.answered) {
      store.ownerComment(uid, decision.text, { kind:'owner' }, [], Date.parse(decision.at), decision.id, known.ask)
      known.answered = decision.id
      dirty = true
    }
    for (const message of messages) if (Date.parse(message.at) >= answeredAt) add(message)
    if (known.receipt !== card.receipt) dirty = true
    known.receipt = card.receipt
    known.revision = card.revision
    return dirty ? store.get(uid) : null
  }

  const onMessage = msg => {
    if (closed || msg?.channel !== 'linked-items') return
    const pending = waiting.get(msg.request)
    const rows = []
    try {
      if (msg.status !== 'offline' && Array.isArray(msg.cards)) {
        for (const card of msg.cards) {
          const row = apply(card)
          if (row) rows.push(row)
        }
        const next = new Map()
        for (const [uid,ref] of referenceAnswers(msg.cards)) {
          const known = seen.get(uid), row = store.get(uid)
          if (known && !known.answered && row?.status === 'needs_you' && Number.isSafeInteger(known.ask) && known.ask > 0 && known.ask === row.questionEvent)
            next.set(uid,{ ref, ask:known.ask })
        }
        rows.push(...service.replaceReferences(next))
        ready = true
      } else if (msg.status === 'offline') {
        ready = false
        rows.push(...service.replaceReferences(new Map()))
      }
      if (rows.length) service.changed(rows)
      if (pending) pending(msg.status)
    } catch (error) {
      ready = false
      rows.push(...service.replaceReferences(new Map()))
      if (rows.length) service.changed(rows)
      console.error('linked items:', error.message)
      pending?.('offline')
    }
  }
  parent.on('message', onMessage)
  const close = () => {
    if (closed) return
    closed = true
    ready = false
    const rows = service.replaceReferences(new Map())
    if (rows.length) service.changed(rows)
    parent.off('message', onMessage)
    parent.off('disconnect', close)
    for (const finish of waiting.values()) finish('offline')
  }
  parent.once('disconnect', close)
  service.isLinked = uid => {
    if (seen.has(uid)) return true
    const row = store.get(uid)
    return row?.source.kind === 'chat' && !!row.madeBy && /^link-[0-9a-f]{64}$/.test(row.source.title)
  }
  service.receipt = uid => seen.get(uid)?.receipt
  service.answer = async input => {
    const { item:uid, botId, text, questionId } = input
    const known = seen.get(uid)
    if (!ready || !known || known.owner.botId !== botId || known.answered ||
        service.referenceOf(store.get(uid)) ||
        input.plain || input.skills || input.images || input.skipped || !text.trim() || text.length > 600 ||
        /[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(text) ||
        (questionId && questionId !== items.botItemEventId(known.ask)) ||
        known.ask !== store.get(uid)?.questionEvent || waiting.size)
      changed('Check the current question and connection. Only a text answer to an open question is supported.')
    const request = randomUUID()
    const outcome = await new Promise(resolve => {
      const finish = status => { waiting.delete(request); resolve(status) }
      waiting.set(request, finish)
      parent.send({ channel:'linked-items', request, uid, question:known.question, title:known.title,
        revision:known.revision, text:text.trim(), permit:input.requestId }, error => { if (error) finish('offline') })
    })
    if (outcome === 'cancelled') throw new BotItemError('answer_cancelled', 'Cancelled. No answer was sent.')
    if (outcome !== 'saved' || !known.answered) changed('Read the latest activity before replying again.')
    return { uid, eventId:items.botItemEventId(store.ownerCommentByRequest(uid, known.answered)), woke:false }
  }
  return close
}
