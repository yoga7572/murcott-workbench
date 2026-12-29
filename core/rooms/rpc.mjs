import { group } from './lib/rooms-lib.generated.mjs'
import { RpcError } from '../rpc/host.mjs'
import { registerRoomProjects } from './project.mjs'

// The baseline host is the private owner UI. If a host supplies caller identity,
// honor it; never derive a principal from request parameters.
export function registerRoomRpc(host, service, presence) {
  if (service.project) registerRoomProjects(host, service)
  const methods = {
    list: [null, async () => ({ groups: await service.list() })],
    create: [group.BotGroupCreate, async p => ({ group: await service.create(p) })],
    update: [group.BotGroupUpdate, async p => ({ group: await service.update(p) })],
    reorder: [group.BotGroupReorder, async p => { await service.reorder(p); return { ok: true } }],
    read: [group.BotGroupRead, p => service.read(p)],
    ...(presence && { presence: [group.BotGroupRead, p => presence(() => service.rosterOf(p))] }),
    turnRows: [group.BotGroupTurnRows, async p => ({ items: await service.turnRows(p) })],
    send: [group.BotGroupSend, async (p, ctx) => ({ message: await service.send(p, ctx?.caller?.kind !== 'paired-device') })],
    stop: [group.BotGroupStop, async p => ({ results: await service.stop(p.groupId, p.botId, p.threadId) })],
    newThread: [group.BotGroupNewThread, p => service.newThread(p.groupId)],
    renameThread: [group.BotGroupRenameThread, async p => ({ group: await service.renameThread(p) })],
    delete: [group.BotGroupDelete, async p => { await service.delete(p.groupId); return { deleted: true } }]
  }
  for (const [name, [schema, handler]] of Object.entries(methods)) {
    host.method('bots.groups.' + name, async (params, ctx) => {
      if (name !== 'list' && ctx && 'caller' in ctx && !['desktop', 'paired-device'].includes(ctx.caller?.kind))
        throw new RpcError('forbidden', 'Use the group chat as its human owner.')
      if (name === 'presence' && ctx?.caller?.kind === 'paired-device')
        throw new RpcError('forbidden', 'Room terminals are available on the host window.')
      let input
      if (!schema) {
        if (params != null && (typeof params !== 'object' || Array.isArray(params) || Object.keys(params).length))
          throw new RpcError('invalid_params', 'Group listing takes no parameters.')
      } else {
        const result = schema.safeParse(params)
        if (!result.success) throw new RpcError('invalid_params',
          'Invalid room request: ' + (result.error.issues[0]?.path.join('.') || name))
        input = result.data
      }
      if (input?.remoteBots !== undefined && ctx?.caller?.kind === 'paired-device')
        throw new RpcError('forbidden', 'Change remote membership from the host window.')
      try { return await handler(input, ctx) } catch (e) {
        // Surface only the known audience errors; arbitrary adapter/database errors
        // remain sanitized by the host.
        const key = e?.data?.botFailure?.code
        if (e?.name === 'BotFailureError' &&
            ['groupMentionAmbiguous', 'groupMentionUnavailable', 'groupReplierNotMember'].includes(key))
          throw new RpcError(key, e.message)
        throw e
      }
    })
  }
}
