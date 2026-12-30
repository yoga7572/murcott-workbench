import { BotItemError, eventViewOf, items, params } from './lib/items-lib.generated.mjs'
import { resolveItem, assertItemsOfBot, parseCursor } from './rpc.mjs'
import { refuse } from '../member/door.mjs'

const { BOT_ITEM_STATUSES, BOT_ITEM_OPEN_STATUSES, BOT_ITEM_LIMITS, parseBotItemEventId } = items
const status = s => s === 'working' ? 'in_progress' : s
const view = item => ({ ...item, status: status(item.status) })
function event(row) {
  const e = eventViewOf(row), { data } = e
  if (e.kind === 'made') e.data = { ...data, status: status(data.status) }
  if (e.kind === 'status') e.data = { ...data, from: status(data.from), to: status(data.to) }
  return e
}
export function registerMemberItems(door, service) {
  async function receipt(row, uid, created) {
    try {
      const [item] = await service.views([row])
      return { uid, number: item.number, created, item: view(item) }
    } catch { return { uid, number: null, created, item: null } }
  }
  const register = (name, schema, run, find) => door.register('item.' + name, {
    write: !!find, find,
    async run(context) {
      try {
        const store = service.store()
        const prior = find && store.get(context.id)
        if (prior) {
          if (prior.ownerBotId !== context.member.id) refuse('not_found', 'No such item.')
          return receipt(prior, context.id, false)
        }
        const parsed = schema.safeParse(context.params)
        if (!parsed.success) refuse('invalid_argument', parsed.error.issues[0].message)
        return await run(context, parsed.data, store)
      } catch (e) { if (e instanceof BotItemError) refuse(e.code, e.message); throw e }
    }
  })
  register('add', params.BotItemsAdd, async ({ member, from, id }, p, store) => {
    service.add(member.id, { title: p.title, description: p.description, doneMeans: p.doneMeans, status: p.status,
      uid: id, startedIn: from.kind === 'group' ? 'group:' + from.id : undefined })
    try { return await receipt(store.get(id), id, true) }
    catch { return { uid: id, number: null, created: true, item: null } }
  }, async (member, id) => {
    if (!service.available) return null
    const row = service.store().get(id)
    return row?.ownerBotId === member.id ? receipt(row, id, false) : null
  })
  register('list', params.BotItemsList, async ({ member }, p, store) => {
    const cursor = parseCursor(p.cursor), limit = Math.min(p.limit ?? 50, 100)
    if (cursor && (!Number.isSafeInteger(cursor.at) || !Number.isSafeInteger(cursor.number)))
      refuse('invalid_argument', 'That --cursor is not one this list printed.')
    const page = service.list({ botId: member.id, actsForAccounts: null, cursor, limit: limit + 1,
      statuses: p.statuses?.length ? p.statuses : p.all ? BOT_ITEM_STATUSES : BOT_ITEM_OPEN_STATUSES })
    const rows = page.items.slice(0, limit), last = rows.at(-1)
    return { botId: member.id, botName: member.name, items: (await service.views(rows)).map(view),
      counts: Object.fromEntries(Object.entries(page.counts).map(([k, v]) => [status(k), v])),
      ...(page.items.length > limit && { nextCursor: `${last.lastActivityAt}:${last.number}` }) }
  })
  register('show', params.BotItemsShow, async ({ member }, p, store) => {
    const row = resolveItem(store, p.item)
    assertItemsOfBot(member.id, [row])
    const after = p.after === undefined ? 0 : parseBotItemEventId(p.after)
    if (!Number.isSafeInteger(after)) refuse('invalid_argument', '--after takes an event id such as e41.')
    const limit = BOT_ITEM_LIMITS.eventsPage, events = store.events(row.uid, after, limit + 1)
    const [item] = await service.views([row], false, true), page = events.slice(0, limit).map(event)
    return { item: view(item), events: page, ...(events.length > limit && { nextCursor: page.at(-1).id }) }
  })
}
