import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createRpcHost } from '../core/rpc/host.mjs'
import { assemble } from '../core/rpc/assemble.mjs'
import { projects, scratch } from './repo-fixtures/git-scratch.mjs'

const list = async ask => (await ask('projectGroup.list')).groups
const repos = async ask => (await ask('repo.list')).repos
async function create(raw, name) {
  const answer = await raw('projectGroup.create', { name, createdFrom: 'manual' })
  assert.equal(answer.ok, true)
  assert.ok(answer.result?.group, 'projectGroup.create must return a group')
  return answer.result.group
}
const add = async (ask, root) => (await ask('repo.add', { path: root })).repo
const move = async (ask, repo, groupId, order) => (await ask('projectGroup.moveProject', { repo, groupId, order })).repo
const update = async (ask, groupId, updates) => (await ask('projectGroup.update', { groupId, updates })).group

test('manual groups trim names, allow duplicates, answer the exact shape and announce each creation', async t => {
  let n = 0
  const { raw, ask, announced } = projects(t, scratch(t), { ids: () => 'g' + ++n, clock: () => 42 })
  const a = await create(raw, '  Same  '), b = await create(raw, 'Same')
  assert.deepEqual(a, { id: 'g1', name: 'Same', parentPath: null, connectionId: null, parentGroupId: null,
    createdFrom: 'manual', tabOrder: 0, isCollapsed: false, color: null, createdAt: 42, updatedAt: 42 })
  assert.deepEqual(b, { ...a, id: 'g2', tabOrder: 1 })
  assert.deepEqual(await list(ask), [a, b])
  assert.deepEqual(announced, [{ type: 'reposChanged' }, { type: 'reposChanged' }])
  const z = await create(raw, 'Z'), first = await create(raw, 'First')
  const ranked = await update(ask, first.id, { tabOrder: 0 })
  assert.deepEqual(await list(ask), [ranked, a, b, z])
})

test('move between groups, append among siblings, order explicitly, move out or use a missing group', async t => {
  const place = scratch(t), { raw, ask, announced } = projects(t, place)
  const a = await create(raw, 'A'), b = await create(raw, 'B')
  const r = await add(ask, place.repository('r')), s = await add(ask, place.repository('s'))
  const u = await add(ask, place.repository('u'))
  announced.length = 0
  const into = await move(ask, 'id:' + r.id, a.id)
  assert.equal(into.projectGroupId, a.id)
  assert.equal(into.projectGroupOrder, 0)
  assert.deepEqual((await repos(ask)).find(x => x.id === r.id), into)
  assert.equal((await move(ask, s.id, a.id, 7)).projectGroupOrder, 7)
  assert.equal((await move(ask, u.id, a.id)).projectGroupOrder, 8)
  assert.equal((await move(ask, r.id, b.id)).projectGroupOrder, 0)
  assert.equal((await move(ask, s.id, b.id)).projectGroupOrder, 1)
  assert.equal((await move(ask, 'path:' + u.path, null, 4)).projectGroupId, undefined)
  const missing = await move(ask, r.id, 'missing')
  assert.equal(missing.projectGroupId, undefined)
  assert.equal(missing.projectGroupOrder, 5)
  assert.deepEqual(await move(ask, r.id, null, 5), missing)
  assert.deepEqual(announced, Array.from({ length: 7 }, () => ({ type: 'reposChanged' })))
  assert.deepEqual((await repos(ask)).find(x => x.id === r.id), missing)
})

test('rename, both orders and display fields survive reopening and unchanged updates do not announce', async t => {
  const place = scratch(t), db = path.join(place.dir, 'repo.sqlite')
  let now = 100
  const first = projects(t, place, { db, clock: () => ++now })
  const a = await create(first.raw, 'A'), b = await create(first.raw, 'B')
  const r = await add(first.ask, place.repository('r'))
  const moved = await move(first.ask, r.id, a.id, 3)
  const changed = await update(first.ask, a.id, { name: '  Renamed ', tabOrder: 6, rootProjectOrder: 9, isCollapsed: true, color: '#abcded' })
  assert.deepEqual(changed, { ...a, name: 'Renamed', tabOrder: 6, rootProjectOrder: 9, isCollapsed: true, color: '#abcded', updatedAt: now })
  assert.deepEqual(await list(first.ask), [b, changed])
  first.announced.length = 0
  assert.deepEqual(await update(first.ask, a.id, { name: 'Renamed', tabOrder: 6, rootProjectOrder: 9, isCollapsed: true, color: '#abcded' }), changed)
  assert.deepEqual(first.announced, [])
  await first.close()
  const second = projects(t, place, { db })
  assert.deepEqual(await list(second.ask), [b, changed])
  assert.deepEqual(await repos(second.ask), [moved])
  const cleared = await update(second.ask, a.id, { rootProjectOrder: null, color: null })
  assert.equal(Object.hasOwn(cleared, 'rootProjectOrder'), false)
  assert.equal(cleared.color, null)
  assert.deepEqual(second.announced, [{ type: 'reposChanged' }])
  await second.close()
  const third = projects(t, place, { db })
  assert.deepEqual(await list(third.ask), [b, cleared])
})

test('deleting a nonempty group leaves projects and their files, including another group, intact', async t => {
  const place = scratch(t), { raw, ask, announced } = projects(t, place)
  const a = await create(raw, 'A'), b = await create(raw, 'B')
  const members = []
  for (const label of ['r', 's', 'u']) {
    const r = await add(ask, place.repository(label))
    members.push(await move(ask, r.id, label === 'u' ? b.id : a.id))
  }
  announced.length = 0
  assert.deepEqual(await ask('projectGroup.delete', { groupId: a.id }), { deleted: true })
  const ungrouped = members.slice(0, 2).map(({ projectGroupId, ...row }) => row)
  assert.deepEqual(await repos(ask), [...ungrouped, members[2]])
  for (const row of members) {
    assert.equal(readFileSync(path.join(row.path, 'a.txt'), 'utf8'), 'one\ntwo\n')
    assert.equal(place.git(row.path, 'status', '--porcelain'), '')
  }
  assert.deepEqual(await list(ask), [b])
  assert.deepEqual(await ask('projectGroup.delete', { groupId: a.id }), { deleted: false })
  assert.deepEqual(announced, [{ type: 'reposChanged' }])
})

test('deleting a group rolls back when ungrouping its projects cannot be written', async t => {
  const place = scratch(t), db = new DatabaseSync(':memory:')
  t.after(() => db.close())
  const { raw, ask, announced, close } = projects(t, place, { db })
  const a = await create(raw, 'A'), r = await add(ask, place.repository('r'))
  const member = await move(ask, r.id, a.id)
  db.exec("CREATE TRIGGER stop_ungroup BEFORE UPDATE OF settings ON repos BEGIN SELECT RAISE(ABORT, 'test refusal'); END;")
  announced.length = 0
  const result = await raw('projectGroup.delete', { groupId: a.id })
  assert.equal(result.ok, false)
  assert.deepEqual(await list(ask), [a])
  assert.deepEqual(await repos(ask), [member])
  assert.deepEqual(announced, [])
  db.exec('DROP TRIGGER stop_ungroup')
  assert.deepEqual(await ask('projectGroup.delete', { groupId: a.id }), { deleted: true })
  await close()
})

test('opening an old database adds the two tables without altering existing project rows', async t => {
  const place = scratch(t), db = path.join(place.dir, 'repo.sqlite')
  const first = projects(t, place, { db })
  const r = await add(first.ask, place.repository('r'))
  await first.close()
  const old = new DatabaseSync(db)
  try { old.exec('DROP TABLE IF EXISTS project_groups; DROP TABLE IF EXISTS project_group_ranks') }
  finally { old.close() }
  const second = projects(t, place, { db })
  assert.deepEqual(await repos(second.ask), [r])
  const a = await create(second.raw, 'A')
  assert.deepEqual(await list(second.ask), [a])
})

test('invalid or unsupported requests do not change stored rows or announce events', async t => {
  const place = scratch(t), { raw, ask, announced } = projects(t, place)
  const a = await create(raw, 'A'), r = await add(ask, place.repository('r'))
  const before = await move(ask, r.id, a.id)
  announced.length = 0
  async function reject(method, params, code, message) {
    const answer = await raw(method, params)
    assert.equal(answer.ok, false)
    assert.equal(answer.error.code, code)
    if (message) assert.equal(answer.error.message, message)
    assert.deepEqual(await list(ask), [a])
    assert.deepEqual(await repos(ask), [before])
    assert.deepEqual(announced, [])
  }
  for (const label of ['', '  ', 7, undefined]) await reject('projectGroup.create', { name: label }, 'invalid_argument', 'Missing group name')
  for (const extra of [{ parentPath: r.path }, { connectionId: 'remote' }, { parentGroupId: a.id }, { createdFrom: 'folder-scan' }, { createdFrom: 'migration' }])
    await reject('projectGroup.create', { name: 'B', ...extra }, 'not_supported')
  for (const edits of [{ name: ' ' }, { name: 3 }, { tabOrder: '1' }, { tabOrder: null }, { rootProjectOrder: '1' },
    { isCollapsed: 'false' }, { color: 1 }])
    await reject('projectGroup.update', { groupId: a.id, updates: { name: 'not saved', ...edits } }, 'invalid_argument')
  await reject('projectGroup.update', { groupId: a.id, updates: { name: 'not saved', hookSettings: {} } }, 'not_supported')
  await reject('projectGroup.update', { groupId: a.id, updates: [] }, 'invalid_argument')
  await reject('projectGroup.moveProject', { repo: 'gone', groupId: a.id }, 'repo_not_found')
  await reject('projectGroup.moveProject', { repo: r.id, groupId: a.id, order: '1' }, 'invalid_argument')
  assert.deepEqual(await ask('projectGroup.update', { groupId: 'gone', updates: { name: 'New' } }), { group: null })
  assert.deepEqual(await ask('projectGroup.delete', { groupId: 'gone' }), { deleted: false })
  assert.deepEqual(announced, [])
})

test('removing and readding a project does not resurrect the old membership', async t => {
  const place = scratch(t), { raw, ask } = projects(t, place)
  const a = await create(raw, 'A'), r = await add(ask, place.repository('r'))
  await move(ask, r.id, a.id)
  await ask('repo.rm', { repo: r.id })
  const added = await add(ask, r.path)
  assert.notEqual(added.id, r.id)
  assert.equal(added.projectGroupId, undefined)
  assert.equal(added.projectGroupOrder, undefined)
  assert.deepEqual(await list(ask), [a])
})

test('assembled host merges Bots and manual groups and persists only permitted Bot ranks across restart', async t => {
  const place = scratch(t), stateDir = path.join(place.dir, 'state')
  mkdirSync(stateDir)
  async function open() {
    const host = createRpcHost({ runtimeId: 'r' })
    const service = await assemble(host, { stateDir, env: { HOME: place.dir, PATH: process.env.PATH } })
    let closed = false
    const close = async () => { if (!closed) { closed = true; await service.close() } }
    t.after(close)
    const got = [], announced = [], page = host.connection({ sendText: text => got.push(JSON.parse(text)), sendBinary() {}, close() {} })
    const emit = service.events.emit
    service.events.emit = event => { announced.push(event); emit(event) }
    let n = 0
    const raw = async (method, params) => {
      const id = String(++n)
      await page.onText(JSON.stringify({ id, method, params }))
      return got.find(row => row.id === id)
    }
    const ask = async (method, params) => {
      const answer = await raw(method, params)
      assert.equal(answer.ok, true, method + ': ' + JSON.stringify(answer.error))
      assert.equal(answer._meta.source, 'real', method)
      return answer.result
    }
    return { raw, ask, close, announced }
  }
  const first = await open()
  assert.deepEqual(await list(first.ask), [])
  await first.ask('bots.create', { name: 'Aster', agent: 'claude' })
  const [bot] = await list(first.ask)
  assert.equal(bot.name, 'Bots')
  assert.equal(bot.botHomesOnly, true)
  const a = await create(first.raw, 'A')
  const status = await first.ask('status.get')
  assert.ok(status.capabilities.includes('projectGroup.root-project-order.v1'))
  assert.ok(!status.capabilities.includes('projectGroup.update-many.v1'))
  assert.equal(a.tabOrder, bot.tabOrder + 1)
  assert.deepEqual(await list(first.ask), [bot, a])
  const r = await add(first.ask, place.repository('r'))
  first.announced.length = 0
  for (const [method, params] of [
    ...[{ name: 'Other' }, { isCollapsed: false }, { color: null }].map(updates => ['projectGroup.update', { groupId: bot.id, updates }]),
    ['projectGroup.delete', { groupId: bot.id }],
    ['projectGroup.moveProject', { repo: r.id, groupId: bot.id }]
  ]) {
    const answer = await first.raw(method, params)
    assert.equal(answer.error?.code, 'not_supported')
    assert.match(answer.error.message, /bot and room folders/)
    assert.deepEqual(await list(first.ask), [bot, a])
    assert.deepEqual(await repos(first.ask), [r])
    assert.deepEqual(first.announced, [])
  }
  const ranked = await update(first.ask, bot.id, { tabOrder: 20, rootProjectOrder: 2 })
  assert.deepEqual(ranked, { ...bot, tabOrder: 20, rootProjectOrder: 2 })
  assert.deepEqual(await list(first.ask), [a, ranked])
  assert.deepEqual(await update(first.ask, bot.id, { tabOrder: 20, rootProjectOrder: 2 }), ranked)
  assert.deepEqual(first.announced, [{ type: 'reposChanged' }])
  await first.close()
  const second = await open()
  assert.deepEqual(await list(second.ask), [a, ranked])
  const cleared = await update(second.ask, bot.id, { rootProjectOrder: null })
  assert.deepEqual(cleared, { ...bot, tabOrder: 20 })
  assert.deepEqual(await list(second.ask), [a, cleared])
  await second.close()
  const third = await open()
  assert.deepEqual(await list(third.ask), [a, cleared])
})
