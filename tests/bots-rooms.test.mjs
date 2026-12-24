import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { existsSync, writeFileSync, readFileSync } from 'node:fs'
import * as lib from '../core/rooms/lib/rooms-lib.generated.mjs'
import { createRoomService } from '../core/rooms/service.mjs'
import { registerRoomRpc } from '../core/rooms/rpc.mjs'
import { registerBotsRpc } from '../core/bots/rpc.mjs'
import { fixture } from './bots-fixtures/catalog.mjs'
import { ownerWire } from './bots-fixtures/wire.mjs'

for (const keep of [false,true]) test('roster → real room → named turn → reopen → explicit host cleanup: ' +
  (keep ? 'retains contents' : 'removes an empty home'), async t => {
  let rooms, bots, w
  const f = fixture(t,{emit:e => w.emit(e),inUse:id => rooms.list().some(g => g.members.some(m => m.botId === id))})
  const ensures = []
  const seats = { subscribe:() => () => {}, ensure(input) { ensures.push(input); return null },
    enqueue() { assert.fail('no usable seat') } }
  async function start() {
    w = ownerWire(); bots = f.open()
    rooms = createRoomService({ lib, db:join(f.dir,'rooms.db'), roster:bots.roster,
      homes:bots.homes, seats, emit:w.emit, ids:f.deps.ids, clock:f.deps.clock })
    await rooms.ready
    registerBotsRpc(w.host,bots); registerRoomRpc(w.host,rooms); await w.subscribe()
  }
  async function stop() {
    w?.close(); await rooms?.close(); rooms = undefined; f.close()
  }
  try {
    await start()
    const {bot:a} = await w.ok('bots.create',{name:'Aster',agent:'pi'})
    const {bot:b} = await w.ok('bots.create',{name:'Birch',agent:'codex',avatarColor:'#aa33bb',avatarOutfit:'hat'})
    const {group:g} = await w.ok('bots.groups.create',{name:'Reading group',botIds:[a.id,b.id]})
    assert.deepEqual(g.members.map(m => m.botId),[a.id,b.id]); assert.equal(g.folder,'group-reading-group')
    assert.deepEqual(w.notices(),[{type:'reposChanged'},{type:'botsChanged',kinds:['groups']}])
    const catalogs = await w.ok('folderWorkspace.list')
    assert.deepEqual(catalogs.folderWorkspaces.map(r => r.id),[a.folderWorkspaceId,b.folderWorkspaceId,g.folderWorkspaceId])
    const home = bots.homes.pathOf(g.folderWorkspaceId)
    assert.equal(catalogs.folderWorkspaces[2].folderPath,home)
    const {groups} = await w.ok('projectGroup.list'); assert.equal(groups.length,1)
    assert.ok(catalogs.folderWorkspaces.every(row => row.projectGroupId === groups[0].id))
    assert.equal((await w.send('bots.delete',{botId:b.id})).error.code,'bot_in_use')
    const where = {groupId:g.id}, msgId = '20000000-0000-4000-8000-000000000001'
    const {message} = await w.ok('bots.groups.send',{...where,revision:g.revision,messageId:msgId,text:'@Birch please read'})
    const page = await w.ok('bots.groups.read',where)
    assert.deepEqual(page.messages,[message]); assert.equal(message.text,'@Birch please read')
    assert.equal(message.turns.length,1); const [turn] = message.turns
    assert.equal(turn.botId,b.id); assert.equal(turn.botName,'Birch'); assert.equal(turn.agent,b.agent)
    assert.equal(turn.avatarColor,b.avatarColor); assert.equal(turn.avatarOutfit,b.avatarOutfit)
    assert.equal(turn.sessionId,g.members[1].sessionId); assert.ok(turn.operationId)
    assert.deepEqual(ensures,[{groupId:g.id,botId:b.id,sessionId:turn.sessionId}])
    if (keep) writeFileSync(join(home,'room-note'),'keep this')
    await stop(); await start()
    assert.deepEqual(await w.ok('bots.list'),{bots:[a,b]})
    assert.deepEqual(await w.ok('folderWorkspace.list'),catalogs)
    assert.deepEqual(await w.ok('projectGroup.list'),{groups})
    assert.equal(bots.homes.pathOf(g.folderWorkspaceId),home)
    assert.deepEqual(await w.ok('bots.groups.read',where),page)
    assert.deepEqual((await w.ok('bots.groups.list')).groups.map(x => x.id),[g.id])
    assert.deepEqual(await w.ok('bots.groups.delete',where),{deleted:true})
    assert.deepEqual(await w.ok('bots.groups.list'),{groups:[]})
    // These are distinct operations, not a claim that the unmodified room RPC cleans the catalog.
    const afterDelete = await w.ok('folderWorkspace.list')
    if (afterDelete.folderWorkspaces.some(row => row.id === g.folderWorkspaceId))
      t.diagnostic('Bare rooms.delete left its workspace registered. Explicit host homes.remove follows.')
    bots.homes.remove(g.folderWorkspaceId)
    assert.equal(bots.homes.pathOf(g.folderWorkspaceId),null)
    assert.equal(existsSync(home),keep)
    if (keep) assert.equal(readFileSync(join(home,'room-note'),'utf8'),'keep this')
    assert.deepEqual((await w.ok('folderWorkspace.list')).folderWorkspaces.map(row => row.id),[a.folderWorkspaceId,b.folderWorkspaceId])
    assert.deepEqual(await w.ok('bots.delete',{botId:b.id}),{deleted:true})
  } finally { await stop() }
})
