// The room owns data, not processes. Its four ports are supplied by the owner host.
import { publicTurn, seatDelivery } from './delivery.mjs'
import { quotedHistory } from './quoted-history.mjs'
import { roomProjects } from './project.mjs'
import { RpcError } from '../rpc/host.mjs'

export function roomError(code, message) { return new RpcError(code, message) }

function roomQueue() {
  const tails = new Map()
  return {
    run(key, work) {
      const result = (tails.get(key) ?? Promise.resolve()).then(work)
      const tail = result.then(() => {}, () => {}).finally(() => {
        if (tails.get(key) === tail) tails.delete(key)
      })
      tails.set(key, tail)
      return result
    },
    drain: () => Promise.all([...tails.values()])
  }
}

export function createRoomService({ lib, db, roster, seats, homes, emit, clock, ids, projectSource }) {
  const connection = new lib.Database(db)
  const store = new lib.store.BotGroupStore(connection)
  const queue = roomQueue()
  let closed = false
  const assertOpen = () => { if (closed) throw new Error('Room service is closed.') }
  const run = (id, work) => { assertOpen(); return queue.run(id, work) }
  const changed = (id) => emit({ type: 'botsChanged', kinds: ['groups'], ...(id && { groupIds: [id] }) })
  const newId = () => ids()
  const newMember = (botId) => ({ botId, sessionId: 'bot-group-member-' + newId() })
  const localOnly = (input) => {
    if (input.remoteBots?.length) throw roomError('groupLocalOnly', 'Only local room members are supported.')
  }
  const select = async (botIds) => {
    if (new Set(botIds).size !== botIds.length) throw roomError('groupBotTwice', 'Choose each bot once.')
    const bots = await roster.list()
    return botIds.map(id => {
      const bot = bots.find(bot => bot.id === id)
      if (!bot) throw roomError('groupBotGone', 'A selected bot is no longer available.')
      if (bot.hostId !== 'local') throw roomError('groupLocalOnly', 'Only local room members are supported.')
      return bot
    })
  }
  const get = (id) => {
    try { return store.get(id) } catch (error) {
      if (error.message === 'Group not found.') throw roomError('group_not_found', error.message)
      throw error
    }
  }
  const room = (id, threadId) => {
    const group = get(id)
    if (threadId && !group.threads?.some(t => t.id === threadId))
      throw roomError('thread_not_found', 'This thread is no longer in the group.')
    return lib.group.botGroupRoom(group, threadId)
  }
  const history = quotedHistory(connection, store, lib.group.fitBotGroupContext)
  const projects = roomProjects(connection, store, projectSource)
  const delivery = seatDelivery({ lib, store, history, projects, seats, get, room, select, run, changed, clock, newId })
  const unsubscribe = seats.subscribe(event => {
    if (!closed) return delivery.receive(event)
  })
  const read = ({ groupId, threadId, beforeSequence, includeReplies, replyRange }) => {
    assertOpen()
    const group = room(groupId, threadId)
    if (includeReplies && replyRange)
      return lib.transcriptRead.readBotGroupReplies({ store }, groupId, threadId, replyRange)
    const recent = store.roomMessages(groupId, threadId, 40, beforeSequence)
    const page = []
    let bytes = 0
    for (let i = recent.length - 1; i >= 0; i--) {
      const { mailFollowUp, ...post } = recent[i]
      const turns = post.turns.map(({ frozenItems, ...source }) => {
        const turn = publicTurn(source)
        if (typeof turn.reply === 'string' && turn.reply.length > 4000) {
          const cut = turn.reply.slice(0, 3999).replace(/[\uD800-\uDBFF]$/u, '')
          return { ...turn, reply: cut + '…' }
        }
        return turn
      })
      const next = { ...post, turns }
      bytes += Buffer.byteLength(JSON.stringify(next)) + 1
      if (page.length && bytes > 1024 * 1024) break
      page.push(next)
    }
    page.reverse()
    return {
      group, messages: page,
      hasEarlier: page.length > 0 && store.roomMessages(groupId, threadId, 1, page[0].sequence).length > 0,
      ...(includeReplies && { replyCursor: store.roomReplies.latestBotGroupReplyId(groupId, threadId) })
    }
  }
  const api = {
    list() { assertOpen(); return store.listing() },
    // A member may be waiting for a long time after admission to its outbox.
    // Recheck authority immediately before typing, without updating the snapshot.
    beforePaste(row) {
      if (closed) return false
      const { groupId, messageId, botId, threadId } = row.origin
      const message = store.message(messageId)
      const turn = message?.turns.find(t => t.operationId === row.dedupeKey && t.botId === botId)
      if (!turn || message.groupId !== groupId || message.threadId !== threadId ||
          turn.revoked || seats.sessionOf(row.seatId) !== turn.sessionId ||
          lib.stoppedTurn.isGroupTurnStopped({ store }, message, turn))
        throw roomError('groupTurnInactive', 'This request or member is no longer active.')
      projects.beforePaste(row.origin)
      return true
    },
    ...(projects.enabled && { project(input, change = false) {
      return run(input.groupId, async () => {
        const group = get(input.groupId)
        const bots = await select(group.members.map(m => m.botId))
        if (change) {
          projects.change(group, bots, input)
          changed(group.id)
        }
        return projects.describe(get(group.id), bots, input.choices)
      })
    } }),
    // Read the actual thread roster. Do not accept session ids or paths from the page.
    rosterOf({ groupId, threadId }) { assertOpen(); return room(groupId, threadId) },
    create(input) {
      const id = newId()
      return run(id, async () => {
        localOnly(input)
        await select(input.botIds)
        if (!input.botIds.length) throw roomError('groupNeedsLocalBot', 'Choose at least one local member.')
        const { folder, folderWorkspaceId } = await homes.create({ groupId: id, name: input.name })
        const group = lib.recordSchema.BotGroupSchema.parse({
          id, name: input.name, hostId: 'local', revision: 1, folder, folderWorkspaceId,
          createdAt: clock(), members: input.botIds.map(newMember), replyMode: { kind: 'bot', botId: input.botIds[0] }
        })
        store.put(group); changed()
        return group
      })
    },
    update(input) {
      return run(input.groupId, async () => {
        const before = get(input.groupId)
        if (before.revision !== input.revision) throw roomError('groupChanged', 'The group changed. Reopen this dialog and try again.')
        localOnly(input)
        const members = input.botIds ?? before.members.map(m => m.botId)
        projects.beforeUpdate(before, members, seats)
        await select(members)
        let mode = input.replyMode ?? before.replyMode
        if (mode.kind === 'bot' && !members.includes(mode.botId)) {
          if (input.replyMode) throw roomError('groupReplierGone', 'Choose a current member in Room replies.')
          mode = { kind: 'mentions' }
        }
        const retired = new Set()
        const revise = (r) => {
          const gone = r.members.filter(m => !members.includes(m.botId)).map(m => m.sessionId)
          for (const session of gone) retired.add(session)
          return { ...r, members: members.map(id => r.members.find(m => m.botId === id) ?? newMember(id)),
            ...(gone.length && { formerSessionIds: [...(r.formerSessionIds ?? []), ...gone] }) }
        }
        const group = { ...revise(before), revision: before.revision + 1, name: input.name ?? before.name, replyMode: mode,
          ...(before.threads && { threads: before.threads.map(revise) }) }
        if (retired.size) {
          for (const post of store.messages(group.id, Number.MAX_SAFE_INTEGER))
            for (const turn of post.turns)
              if (retired.has(turn.sessionId)) await delivery.cancelQueued(turn)
        }
        store.transaction(() => {
          store.put(group)
          if (!retired.size) return
          for (const post of store.messages(group.id, Number.MAX_SAFE_INTEGER)) {
            const removed = post.turns.filter(t => retired.has(t.sessionId))
            if (!removed.length) continue
            store.delivered(removed.map(t => t.operationId))
            store.update({ ...post, turns: post.turns.map(t => retired.has(t.sessionId)
              ? { ...t, revoked: true, frozenItems: [] } : t) })
          }
        })
        changed()
        return group
      })
    },
    reorder({ groupId, sidebarOrder }) {
      return run(groupId, () => { get(groupId); store.setSidebarOrder(groupId, sidebarOrder); changed(); return { ok: true } })
    },
    newThread(groupId) {
      return run(groupId, async () => {
        const before = get(groupId)
        if (!before.members.length) throw roomError('groupEmptyBeforeThread', 'Add a bot before starting a thread.')
        const bots = await select(before.members.map(m => m.botId))
        const threadId = 'bot-group-thread-' + newId()
        const thread = { id: threadId, createdAt: clock(), members: bots.map(b => newMember(b.id)) }
        const group = { ...before, threads: [...(before.threads ?? []), thread] }
        store.put(group); changed()
        return { group, threadId }
      })
    },
    renameThread(input) {
      return run(input.groupId, () => {
        room(input.groupId, input.threadId)
        const before = get(input.groupId)
        const title = lib.recordSchema.BotGroupThreadName.parse(input.title)
        const group = { ...before, threads: before.threads.map(t => t.id === input.threadId ? { ...t, title } : t) }
        store.put(group); changed(group.id)
        return group
      })
    },
    delete(groupId) {
      return run(groupId, async () => {
        projects.beforeUpdate(get(groupId), [], seats)
        for (const post of store.messages(groupId, Number.MAX_SAFE_INTEGER))
          for (const turn of post.turns) await delivery.cancelQueued(turn)
        store.deleteGroup(groupId); changed()
      })
    },
    read,
    send: delivery.send,
    stop: delivery.stop,
    pump() { assertOpen(); return delivery.pump() },
    turnRows({ groupId, threadId }) { assertOpen(); room(groupId, threadId); return [] },
    async close() {
      if (closed) return
      closed = true
      unsubscribe()
      await queue.drain()
      connection.close()
    }
  }
  api.ready = delivery.resume()
  // Callers that only use the synchronous read API need not install an immediate
  // handler; awaiting ready still reports the original recovery failure.
  api.ready.catch(() => {})
  return api
}
