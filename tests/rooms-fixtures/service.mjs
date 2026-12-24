import * as lib from '../../core/rooms/lib/rooms-lib.generated.mjs'
import { createRoomService } from '../../core/rooms/service.mjs'
export { lib }
export function fixture(t, options = {}) {
  let tick = 5000, n = 0
  const events = [], homeRequests = []
  const bots = ['Aster', 'Birch', 'Cedar'].map((name, i) => ({
    id: String(i + 1), name, hostId: 'local', agent: 'claude', avatar: null
  }))
  const service = createRoomService({
    lib, db: ':memory:', roster: { list: () => bots },
    seats: { subscribe: () => () => {}, ensure: () => null },
    homes: { create(input) { homeRequests.push(input); return { folder: 'room/' + input.groupId, folderWorkspaceId: 'w-' + input.groupId } } },
    emit: e => events.push(e), clock: () => ++tick,
    ids: () => '00000000-0000-4000-8000-' + String(++n).padStart(12, '0'), ...options
  })
  t.after(() => service.close())
  const create = (botIds = ['1', '2']) => service.create({ name: 'Meeting', botIds })
  return { service, create, bots, events, homeRequests }
}
