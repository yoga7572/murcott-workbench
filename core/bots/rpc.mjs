import { RpcError } from '../rpc/host.mjs'
import { folderMethods } from './folders.mjs'
import { nothing } from './nothing.mjs'

function listing(params, read, key) {
  if (params != null && (typeof params !== 'object' || Array.isArray(params) || Object.keys(params).length))
    throw new RpcError('invalid_params', 'Listing takes no parameters.')
  return { [key]: read() }
}

// Install on the private owner host, not a connection shared with agents.
// `chats` (chats.mjs) opens one-to-one chats; without it that method is not registered.
export function registerBotsRpc(host, bots, { chats = null } = {}) {
  const endpoints = {
    'bots.list': p => listing(p, bots.list, 'bots'),
    'bots.create': p => ({ bot: bots.create(p) }),
    'bots.update': p => ({ bot: (chats ?? bots).update(p) }),
    'bots.delete': p => (chats ?? bots).delete(p),
    'folderWorkspace.list': p => listing(p, bots.folders, 'folderWorkspaces'),
    ...folderMethods(bots, { renamed: chats?.folderRenamed }),
    'projectGroup.list': p => listing(p, bots.groups, 'groups'),
    ...(chats && { 'bots.chat.open': async p => ({ sessionId: (await chats.open(p)).sessionId }) }),
    ...nothing(bots)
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
