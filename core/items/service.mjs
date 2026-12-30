// The host's item file. All mutations and their rules belong to the bundled store.
import { referenceWait } from './references.mjs'
import { BotItemError, BotItemsStore, botItemViewsFromRows, changeScope, items } from './lib/items-lib.generated.mjs'

const { BOT_ITEM_LIMITS, BOT_ITEM_OPEN_STATUSES } = items
export function allOpenItems(store, query, statuses = BOT_ITEM_OPEN_STATUSES) {
  const open = []
  let cursor
  for (;;) {
    const page = store.list({ ...query, statuses, skipCounts: true,
      limit: BOT_ITEM_LIMITS.listPageMax + 1, ...(cursor && { cursor }) })
    open.push(...page.items.slice(0, BOT_ITEM_LIMITS.listPageMax))
    const last = open.at(-1)
    if (page.items.length <= BOT_ITEM_LIMITS.listPageMax) return open
    cursor = { at: last.lastActivityAt, number: last.number }
  }
}
function linkView({ kind, ref }) {
  switch (kind) {
    case 'dispatch': return { kind, ref, state: 'unknown', latest: null, title: null,
      host: null, startedAt: null, settledAt: null, report: null, pr: null }
    case 'automation': return { kind, ref, name: null, active: false }
    case 'pr': return { kind, ref, pr: null }
    default: return { kind, ref }
  }
}
export function openItems({ path, bots, emit, clock = Date.now }) {
  let db = null
  try { db = BotItemsStore.open(path, { slackIntentsEnabled: false }) }
  catch (error) { console.error('murcott items: ' + String(error?.message ?? error)) }
  const store = () => {
    if (!db) throw new BotItemError('items_unavailable', 'The items file is unavailable.')
    return db
  }
  const actor = botId => {
    if (!bots.list().some(bot => bot.id === botId)) throw new BotItemError('bot_not_found', 'No such bot.')
    return { kind: 'bot', botId, chatId: bots.chats.of(botId).sessionId }
  }
  const actorOf = uid => {
    const row = store().get(uid)
    if (!row) throw new BotItemError('not_found', 'The item is gone.')
    return actor(row.ownerBotId)
  }
  // Keep the imported evidence as a revocable read projection. In particular,
  // the original question and all owner/event history stay untouched.
  let references = new Map()
  const referenceOf = row => {
    if (!row) return undefined
    const evidence = references.get(row.uid)
    return row.status === 'needs_you' && evidence && evidence.ask === row.questionEvent ? evidence.ref : undefined
  }
  const replaceReferences = next => {
    const rows = []
    for (const uid of new Set([...references.keys(), ...next.keys()])) {
      if (JSON.stringify(references.get(uid)) === JSON.stringify(next.get(uid))) continue
      const row = db?.get(uid)
      if (row) rows.push(row)
    }
    references = next
    return rows
  }
  const projectedCounts = (scope, counts) => {
    if (!references.size || !counts.needs_you) return counts
    const { botId, actsForAccounts, chatIds, viaHandoff, link } = scope
    const moved = allOpenItems(store(), { botId, actsForAccounts, chatIds, viaHandoff, link }, ['needs_you']).filter(referenceOf).length
    if (!moved) return counts
    const result = { ...counts, needs_you:counts.needs_you-moved, waiting:(counts.waiting ?? 0)+moved }
    if (!result.needs_you) delete result.needs_you
    return result
  }
  // Member list pagination must filter the same effective status before taking
  // the page. Unlinked items retain the exact existing store query.
  const list = query => {
    const s = store()
    if (!references.size) return s.list(query)
    const { statuses, limit } = query
    const wanted = new Set(statuses)
    const raw = wanted.has('waiting') ? [...new Set([...statuses,'needs_you'])] : statuses
    let cursor = query.cursor
    const rows = []
    let counts
    for (;;) {
      const page = s.list({ ...query, statuses:raw, cursor, ...(counts && { skipCounts:true }) })
      counts ??= projectedCounts(query,page.counts)
      rows.push(...page.items.filter(row => wanted.has(referenceOf(row) ? 'waiting' : row.status)))
      if (rows.length >= limit || page.items.length < limit) break
      const last = page.items.at(-1)
      cursor = { at:last.lastActivityAt, number:last.number }
    }
    return { items:rows.slice(0,limit), counts }
  }
  const needsYou = () => {
    const s = store(), botIds = bots.list().map(bot => bot.id), at = clock()
    if (!references.size) return s.needsYou(botIds, at)
    const affected = new Set()
    for (const uid of references.keys()) {
      const row = s.get(uid)
      if (row && referenceOf(row)) affected.add(row.ownerBotId)
    }
    if (!affected.size) return s.needsYou(botIds, at)
    const result = s.needsYou(botIds.filter(id => !affected.has(id)), at)
    let staleInMs = result.staleInMs ?? Infinity
    for (const botId of botIds.filter(id => affected.has(id))) {
      const visible = []
      for (const row of allOpenItems(s, { botId, actsForAccounts:null }, ['needs_you'])) {
        if (referenceOf(row)) continue
        if (row.snoozedUntil > at) staleInMs = Math.min(staleInMs, row.snoozedUntil-at)
        else visible.push(row.uid)
      }
      if (!visible.length) continue
      result.counts[botId] = visible.length
      let last = 0
      for (let i=0; i<visible.length; i+=100)
        for (const fact of s.markFacts(botId, visible.slice(i,i+100))) last = Math.max(last,fact.othersLastEventId)
      result.othersLast[botId] = last
    }
    if (staleInMs < Infinity) result.staleInMs = staleInMs
    return result
  }
  const logError = error => console.error('murcott items: ' + String(error?.message ?? error))
  const changed = rows => {
    try {
      const scope = changeScope.botItemsChangeScope([...new Map(rows.map(row => [row.uid, row])).values()])
      if (!scope) return
      for (const id of scope.botIds)
        if (scope.itemUids[id].length > changeScope.BOT_CHANGE_ITEM_UIDS_MAX) delete scope.itemUids[id]
      if (!Object.keys(scope.itemUids).length) delete scope.itemUids
      const notice = { type: 'botsChanged', ...scope }
      try { notice.needsYou = needsYou() }
      catch (error) { logError(error) }
      emit(notice)
    } catch (error) { logError(error) }
  }
  const written = (outcome, ownerBotId) => {
    changed([{ uid: outcome.uid, ownerBotId }])
    return outcome
  }
  const viewDeps = { bots: bots.list, owningChat: row => ({ id: row.chatId, kind: 'home', title: null }),
    join: { readLinkedWorkers: () => new Map(), linkView } }
  return {
    get available() { return db !== null },
    store, changed, needsYou, referenceOf, replaceReferences, projectedCounts, list,
    async views(rows, summary = false, waiting = false, includeLinks = true) {
      const views = await botItemViewsFromRows(viewDeps, rows,
        store().viewRows(rows.map(row => row.uid), waiting, undefined, includeLinks),
        summary, summary && includeLinks)
      return views.map((view,i) => {
        const ref = referenceOf(rows[i])
        if (!ref || view.status !== 'needs_you') return view
        const { waitingAsk, ...rest } = view
        return { ...rest, status:'waiting', question:null, wait:referenceWait(ref,rows[i]) }
      })
    },
    add(botId, { title, status = 'planned', description, doneMeans, links = [], uid, startedIn }) {
      const s = store(), who = actor(botId)
      return written(s.add({ ownerBotId: botId, chatId: who.chatId, source: { kind: 'home', title: null },
        title, status, description, doneMeans, links, uid, startedIn }, who, clock()), botId)
    },
    set(uid, changes) {
      const s = store(), who = actorOf(uid)
      return written(s.set(uid, changes, who, clock()), who.botId)
    },
    comment(uid, text) {
      const s = store(), who = actorOf(uid)
      return written(s.comment(uid, text, who, [], clock()), who.botId)
    },
    close(uid, to, note) {
      const s = store(), who = actorOf(uid)
      return written(s.close(uid, to, note, who, undefined, clock()), who.botId)
    },
    ownerStatus(input, rows) {
      const result = store().ownerStatus(input, { kind: 'owner' }, clock())
      changed(rows)
      return result
    },
    ownerSnooze(input, rows) {
      const result = store().ownerSnooze(input, { kind: 'owner' }, clock())
      changed(rows)
      return result
    },
    forgetBot(botId) {
      const s = store(), rows = allOpenItems(s, { botId, actsForAccounts: null })
      const result = s.forgetBot(botId, clock())
      changed(rows)
      return result
    },
    dispose() { if (db) { db.dispose(); db = null } }
  }
}
