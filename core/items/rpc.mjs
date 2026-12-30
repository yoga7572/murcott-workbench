// The private owner's item panel; the host does not deliver item mail yet.
import { RpcError } from '../rpc/host.mjs'
import { BotItemError, eventViewOf, items, params } from './lib/items-lib.generated.mjs'
import { allOpenItems } from './service.mjs'

const { BOT_ITEM_STATUSES, BOT_ITEM_LIMITS, botItemEventId, parseBotItemEventId } = items
export function resolveItem(store, ref) {
  const name = ref.trim(), numeric = /^\d+$/.test(name)
  const item = numeric ? store.byNumber(Number(name)) : store.get(name)
  if (!item) throw new BotItemError('not_found', numeric
    ? `No item ${name} on this computer. \x60murcott-shell bot item list --all\x60 lists them.`
    : `Item ${name} was never made: a request named it, but making it failed. If it is still wanted, add it with \x60murcott-shell bot item add\x60.`)
  return item
}
export function assertItemsOfBot(botId, rows) {
  const stray = botId === undefined ? undefined : rows.find(row => row.ownerBotId !== botId)
  if (stray) throw new BotItemError('not_found', `No item ${stray.number}.`)
}
export function parseCursor(cursor) {
  const match = cursor ? /^(\d+):(\d+)$/.exec(cursor) : null
  if (cursor && !match) throw new BotItemError('invalid_argument', 'That --cursor is not one this list printed.')
  return match ? { at: Number(match[1]), number: Number(match[2]) } : undefined
}
export function itemMethods(service, bots) {
  const methods = {}
  function register(name, schema, fn) {
    methods['bots.items.owner.' + name] = async input => {
      try {
        const store = service.store(), parsed = schema.safeParse(input)
        if (!parsed.success) throw new RpcError('invalid_params', parsed.error.issues[0].message)
        return await fn(parsed.data, store)
      } catch (error) {
        if (error instanceof BotItemError) throw new RpcError(error.code, error.message)
        throw error
      }
    }
  }
  register('list', params.BotItemsOwnerList, async (p, store) => {
    const chatIds = p.chatIds ?? (p.chatId === undefined ? undefined : [p.chatId])
    const scope = { botId: p.botId, actsForAccounts: null, ...(chatIds && { chatIds, viaHandoff: true }) }
    const seenEventId = () => botItemEventId(bots.itemsSeen.of(p.botId) ?? 0)
    if (p.uids) {
      const named = store.list({ ...scope, statuses: p.needsYouOnly ? ['needs_you'] : BOT_ITEM_STATUSES,
        ...(p.needsYouOnly && { skipCounts: true }), uids: p.uids, limit: p.uids.length })
      const views = await service.views(named.items, p.summary, false, !p.needsYouOnly)
      return { items: p.needsYouOnly ? views.filter(item => item.status === 'needs_you') : views,
        counts: p.needsYouOnly ? {} : service.projectedCounts(scope,named.counts), seenEventId: seenEventId() }
    }
    if (p.needsYouOnly) {
      const rows = allOpenItems(store, scope, ['needs_you'])
      const views = await service.views(rows, p.summary, false, false)
      return { items: views.filter(item => item.status === 'needs_you'), counts: {}, seenEventId: seenEventId() }
    }
    const cursor = parseCursor(p.closedCursor), size = p.closedLimit ?? BOT_ITEM_LIMITS.listPage
    const open = cursor && p.closedOnly ? [] : allOpenItems(store, scope)
    const closed = store.list({ ...scope, statuses: ['done', 'canceled'], limit: size + 1, ...(cursor && { cursor }) })
    const page = closed.items.slice(0, size), last = page.at(-1), uids = new Set(page.map(row => row.uid))
    return { items: await service.views([...open.filter(row => !uids.has(row.uid)), ...page], p.summary),
      counts: service.projectedCounts(scope,closed.counts), seenEventId: seenEventId(),
      ...(closed.items.length > size && last ? { nextClosedCursor: `${last.lastActivityAt}:${last.number}` } : {}) }
  })
  register('show', params.BotItemsOwnerShow, async (p, store) => {
    const row = resolveItem(store, p.item)
    assertItemsOfBot(p.botId, [row])
    const after = p.after === undefined ? 0 : parseBotItemEventId(p.after)
    const before = p.before === undefined ? 0 : parseBotItemEventId(p.before)
    if (after === null || before === null) throw new BotItemError('invalid_argument', 'after and before take an event id such as e41.')
    const limit = BOT_ITEM_LIMITS.eventsPage
    const [stored] = await service.views([row], false, true)
    const receipt = service.receipt?.(row.uid)
    const item = receipt ? { ...stored, doneMeans:[stored.doneMeans, receipt].filter(Boolean).join('\n\n') } : stored
    if (p.newest) {
      const events = store.eventsBefore(row.uid, before, limit + 1), page = events.slice(-limit).map(eventViewOf)
      return { item, events: page, ...(events.length > limit && page[0] ? { earlierCursor: page[0].id } : {}) }
    }
    const events = store.events(row.uid, after, limit + 1), page = events.slice(0, limit).map(eventViewOf)
    return { item, events: page, ...(events.length > limit && page.length ? { nextCursor: page.at(-1).id } : {}) }
  })
  register('status', params.BotItemsOwnerStatus, (p, store) => {
    const { items: rows } = store.ownerStatusTargets(p.items)
    assertItemsOfBot(p.botId, rows)
    if (rows.some(row => service.isLinked?.(row.uid)))
      throw new RpcError('invalid_argument', 'Reply to the question in the item. Status alone is not an answer.')
    const result = service.ownerStatus({ uids: rows.map(row => row.uid), to: p.status,
      reason: p.reason, note: p.note, comment: p.comment }, rows)
    return { items: result.items.map(({ uid, eventId }) => ({ uid, eventId: eventId === null ? null : botItemEventId(eventId), woke: false })) }
  })
  register('snooze', params.BotItemsOwnerSnooze, (p, store) => {
    const rows = p.items.map(entry => resolveItem(store, entry.item))
    assertItemsOfBot(p.botId, rows)
    const result = service.ownerSnooze({ items: rows.map((row, i) => ({
      uid: row.uid, othersLastEventId: parseBotItemEventId(p.items[i].othersLastEventId) ?? 0
    })), until: p.until }, rows)
    return { items: result.items.map(({ uid, eventId }) => ({ uid, eventId: eventId === null ? null : botItemEventId(eventId) })) }
  })
  register('opened', params.BotItemsOwnerOpened, (p, store) => {
    const requested = p.seenEventId === undefined ? null : parseBotItemEventId(p.seenEventId)
    if (p.seenEventId !== undefined && requested === null) throw new BotItemError('invalid_argument', 'seenEventId takes an event id such as e41.')
    const latest = store.latestEventId(p.botId)
    return { seenEventId: botItemEventId(bots.itemsSeen.advance(p.botId, requested === null ? latest : Math.min(requested, latest))) }
  })
  register('comment', params.BotItemsOwnerComment, p => {
    if (service.answer && service.isLinked(p.item)) return service.answer(p)
    throw new RpcError('invalid_argument', 'Comments on an item do not reach the bot yet. Write to it in its chat.')
  })
  register('reassign', params.BotItemsOwnerReassign, () => {
    throw new RpcError('invalid_argument', 'Murcott cannot give an item to someone else yet.')
  })
  register('mark', params.BotItemsOwnerMark, () => { throw new RpcError('method_not_found', 'Unknown method') })
  return methods
}
