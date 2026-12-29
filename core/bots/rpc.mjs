import { RpcError } from '../rpc/host.mjs'
import { folderMethods } from './folders.mjs'
import { nothing } from './nothing.mjs'
import { itemMethods } from '../items/rpc.mjs'

function listing(params, read, key) {
  if (params != null && (typeof params !== 'object' || Array.isArray(params) || Object.keys(params).length))
    throw new RpcError('invalid_params', 'Listing takes no parameters.')
  return { [key]: read() }
}

// Install on the private owner host, not a connection shared with agents.
// `chats` (chats.mjs) opens one-to-one chats; without it that method is not registered.
export function registerBotsRpc(host, bots, { chats = null, presence = null, groups = bots.groups, items = null } = {}) {
  for (const action of ['modelStatus','switchModel']) if (chats?.[action]) host.method('bots.chat.'+action, (p,ctx) => {
    if (ctx && 'caller' in ctx && ctx.caller?.kind !== 'desktop')
      throw new RpcError('forbidden', 'Use the local desktop.')
    return chats[action](p)
  })
  if (chats?.view) host.method('bots.chat.view', (p, ctx) => {
    if (ctx && 'caller' in ctx && ctx.caller?.kind !== 'desktop')
      throw new RpcError('forbidden', 'Use the local desktop.')
    if (typeof p?.botId !== 'string' || !p.botId.trim() || Object.keys(p).length !== 1)
      throw new RpcError('invalid_params', 'Only a bot id is accepted.')
    return chats.view(p)
  })
  if (presence) host.method('bots.chat.presence', (p, ctx) => {
    if (ctx && 'caller' in ctx && ctx.caller?.kind !== 'desktop')
      throw new RpcError('forbidden', 'Use the local desktop.')
    if (typeof p?.botId !== 'string' || !p.botId.trim() || Object.keys(p).length !== 1)
      throw new RpcError('invalid_params', 'Only a bot id is accepted.')
    return presence(p.botId)
  })
  const endpoints = {
    'bots.list': p => {
      const answer = listing(p, bots.list, 'bots')
      if (!items?.available) return answer
      answer.bots = answer.bots.map(bot => {
        const seen = bots.itemsSeen.of(bot.id)
        return seen === undefined ? bot : { ...bot, itemsSeen: seen }
      })
      let count
      try { count = items.needsYou() }
      catch (error) {
        console.error('murcott items: ' + String(error?.message ?? error))
        return answer
      }
      const { counts, at, othersLast, staleInMs } = count
      return { ...answer, needsYou: counts, needsYouAt: at, needsYouOthersLast: othersLast,
        ...(staleInMs !== undefined && { needsYouStaleInMs: staleInMs }) }
    },
    'bots.create': p => ({ bot: bots.create(p) }),
    'bots.update': p => ({ bot: (chats ?? bots).update(p) }),
    'bots.delete': p => {
      const result = (chats ?? bots).delete(p)
      if (items && result.deleted) {
        try { items.forgetBot(p.botId) }
        catch (error) { console.error('murcott items: ' + String(error?.message ?? error)) }
      }
      return result
    },
    'folderWorkspace.list': p => listing(p, bots.folders, 'folderWorkspaces'),
    ...folderMethods(bots, { renamed: chats?.folderRenamed }),
    'projectGroup.list': p => listing(p, groups, 'groups'),
    ...(chats && { 'bots.chat.open': async p => ({ sessionId: (await chats.open(p)).sessionId }) }),
    ...nothing(bots),
    ...(items && itemMethods(items, bots))
  }
  for (const [name, handle] of Object.entries(endpoints)) host.method(name, (params, ctx) => {
    if (ctx && 'caller' in ctx && !['desktop','paired-device'].includes(ctx.caller?.kind))
      throw new RpcError('forbidden', 'Use the private owner interface.')
    return handle(params)
  })
  // Asked with an abort signal when an agent is to start in the new folder; it then arrives as a
  // stream, and a stream nobody handles is never answered.
  host.stream('folderWorkspace.create', endpoints['folderWorkspace.create'])
}
