import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, renameSync, rmdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { createBotChats } from '../core/bots/chats.mjs'
import { registerBotsRpc } from '../core/bots/rpc.mjs'
import { fixture } from './bots-fixtures/catalog.mjs'
import { ownerWire } from './bots-fixtures/wire.mjs'

const repoEvent = { type: 'reposChanged' }
async function open(t, wrap = bots => ({ chats: undefined, bots })) {
  const w = ownerWire(); t.after(w.close)
  const f = fixture(t, { emit: w.emit }), { bots, chats } = wrap(f.open())
  registerBotsRpc(w.host, bots, chats && { chats })
  const { bot } = await w.ok('bots.create', { name: 'Ada', agent: 'codex' })
  await w.subscribe()
  const id = bot.folderWorkspaceId
  return { w, f, bots, bot, id, folder: bots.homes.pathOf(id),
    update: async updates => (await w.ok('folderWorkspace.update', { folderWorkspaceId: id, updates })).folderWorkspace,
    status: async p => (await w.ok('folderWorkspace.getPathStatus', p)).status }
}

test('a folder is shown as it is listed, and an unknown one is null', async t => {
  const { w, id } = await open(t)
  const { folderWorkspaces: [listed] } = await w.ok('folderWorkspace.list')
  assert.deepEqual(await w.ok('folderWorkspace.show', { folderWorkspaceId: id }), { folderWorkspace: listed })
  assert.deepEqual(await w.ok('folderWorkspace.show', { folderWorkspaceId: 'gone' }), { folderWorkspace: null })
  assert.equal((await w.send('folderWorkspace.show', {})).error.code, 'invalid_params')
})

test('path status says what is on the disk, for a folder, the group and a plain path', async t => {
  const { w, f, bots, id, folder, status } = await open(t)
  const own = { scope: 'folder-workspace', folderWorkspaceId: id }
  assert.deepEqual(await status(own), { path: folder, exists: true })
  const [group] = bots.groups()
  assert.deepEqual(await status({ scope: 'project-group', projectGroupId: group.id }), { path: group.parentPath, exists: true })
  writeFileSync(join(f.dir, 'file'), '')
  assert.deepEqual(await status({ scope: 'path', path: join(f.dir, 'file') }), { path: join(f.dir, 'file'), exists: false, reason: 'not-directory' })
  assert.deepEqual(await status({ scope: 'path', path: join(f.dir, 'no') }), { path: join(f.dir, 'no'), exists: false, reason: 'missing' })
  assert.equal((await status({ scope: 'path', path: f.dir, connectionId: 'ssh' })).reason, 'unavailable')

  renameSync(folder, folder + '-away')
  assert.deepEqual(await status(own), { path: folder, exists: false, reason: 'missing' })
  // Another folder in its place is refused by files and terminals, so it does not count as there.
  mkdirSync(folder)
  assert.deepEqual(await status(own), { path: folder, exists: false, reason: 'missing' })
  rmdirSync(folder); renameSync(folder + '-away', folder)
  assert.equal((await status(own)).exists, true)

  for (const [p, code] of [[{ scope: 'folder-workspace', folderWorkspaceId: 'x' }, 'folder_workspace_path_scope_not_found'],
    [{ scope: 'project-group', projectGroupId: 'x' }, 'folder_workspace_path_scope_not_found'],
    [{ scope: 'path', path: 'relative' }, 'invalid_params'], [{}, 'invalid_params'], [undefined, 'invalid_params']])
    assert.equal((await w.send('folderWorkspace.getPathStatus', p)).error.code, code)
})

test('what the page writes on a folder is kept over a restart and announced once', async t => {
  const { w, f, bots, id, update } = await open(t)
  const wrote = { isUnread: true, isPinned: true, comment: 'mine', sortOrder: 5, manualOrder: 2, lastActivityAt: 900, workspaceStatus: 'done' }
  const after = await update(wrote)
  assert.deepEqual(w.notices(), [repoEvent])
  assert.deepEqual({ ...after, ...wrote }, after); assert.equal(after.name, 'Ada')
  assert.deepEqual(await update(wrote), after)
  assert.deepEqual(w.notices(), [], 'writing the same again changes nothing')
  bots.close()
  assert.deepEqual(f.open().folders(), [after])
  assert.equal(after.id, id)
})

test('a new folder name reaches the tabs, and leaves the bot and its folder as they are', async t => {
  const told = []
  const { w, bots, bot, folder, update, id } = await open(t, bots => ({ bots,
    chats: createBotChats({ bots, driver: null, book: { renamed: x => told.push([x, bots.homes.nameOf(x.worktree.slice(7))]) } }) }))
  assert.equal((await update({ name: '  Home  ' })).name, 'Home')
  assert.deepEqual(told, [[{ worktree: 'folder:' + id }, 'Home']])
  assert.equal(bots.list()[0].name, 'Ada'); assert.equal(bots.homes.pathOf(id), folder)
  assert.equal((await update({ name: ' ' })).name, 'Home')
  await update({ name: 'Home' }); assert.equal(told.length, 1)
  await w.ok('bots.update', { botId: bot.id, updates: { name: 'Bea' } })
  assert.equal(bots.folders()[0].name, 'Bea')
})

test('review notes: a stale writer keeps the others, and a delivered note goes unless it was edited', async t => {
  const { update } = await open(t)
  const note = (id, body = id) => ({ id, worktreeId: 'w', filePath: 'a.txt', lineNumber: 1, body, createdAt: 1, side: 'modified' })
  const a = note('a'), b = note('b'), c = note('c')
  assert.deepEqual((await update({ diffComments: [a, b] })).diffComments, [a, b])
  // Started from [a] alone: adds c, edits a, knows nothing of b.
  const a2 = note('a', 'changed')
  assert.deepEqual((await update({ diffComments: [a2, c], diffCommentsBase: [a] })).diffComments, [a2, b, c])
  assert.deepEqual((await update({ diffComments: [a2, c], diffCommentsBase: [a2, b, c] })).diffComments, [a2, c])
  assert.deepEqual((await update({ deliveredDiffCommentSnapshots: [a, c] })).diffComments, [a2])
  assert.deepEqual((await update({ diffComments: [] })).diffComments, [])
})

test('what cannot be done is refused in words and nothing is written', async t => {
  const { w, bots, id, update } = await open(t), before = bots.folders()
  for (const updates of [{ folderPath: '/x' }, { linkedTask: { provider: 'jira' } }, { linkedItems: [{}] }, { other: 1 }]) {
    const r = await w.send('folderWorkspace.update', { folderWorkspaceId: id, updates: { comment: 'no', ...updates } })
    assert.equal(r.error?.code, 'not_supported'); assert.match(r.error.message, /\w+ \w+/)
  }
  for (const updates of [5, { isUnread: 'yes' }, { sortOrder: null }, { comment: 4 }, { name: 4 }, { diffComments: [{}] }, { diffCommentsBase: 1 }])
    assert.equal((await w.send('folderWorkspace.update', { folderWorkspaceId: id, updates })).error?.code, 'invalid_params')
  assert.deepEqual(w.notices(), [])
  for (const [method, p] of [['folderWorkspace.create', { projectGroupId: 'g' }], ['folderWorkspace.delete', { folderWorkspaceId: id }]])
    assert.equal((await w.send(method, p)).error?.code, 'not_supported')
  assert.deepEqual(bots.folders(), before)
  assert.deepEqual(await w.ok('folderWorkspace.update', { folderWorkspaceId: 'gone', updates: { comment: 'x' } }), { folderWorkspace: null })
  assert.deepEqual(await w.ok('folderWorkspace.delete', { folderWorkspaceId: 'gone' }), { deleted: false })
  // Clearing a link that was never there is not a refusal.
  assert.deepEqual((await update({ linkedTask: null, linkedItems: [] })).linkedItems, [])
})

test('the notes on a folder go with it', async t => {
  const { w, bots, bot, update } = await open(t)
  await update({ comment: 'x' })
  assert.deepEqual(await w.ok('bots.delete', { botId: bot.id }), { deleted: true })
  const room = bots.homes.create({ groupId: 'r', name: 'Room' })
  await w.ok('folderWorkspace.update', { folderWorkspaceId: room.folderWorkspaceId, updates: { isPinned: true } })
  bots.homes.remove(room.folderWorkspaceId)
  assert.deepEqual(bots.folders(), [])
})
