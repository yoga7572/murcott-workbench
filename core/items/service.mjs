// The host's item file. All mutations and their rules belong to the bundled store.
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
  const needsYou = () => store().needsYou(bots.list().map(bot => bot.id), clock())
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
    store, changed, needsYou,
    views(rows, summary = false, waiting = false, includeLinks = true) {
      return botItemViewsFromRows(viewDeps, rows,
        store().viewRows(rows.map(row => row.uid), waiting, undefined, includeLinks),
        summary, summary && includeLinks)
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
