import test from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { append, init, show } from '../core/ledger.mjs'
import { rulingsOf } from '../core/tasks/rulings.mjs'
import { openRecords } from '../core/ui/store.mjs'
import { boot, deliver, handed, made, place, until } from './tasks-fixture.mjs'
import { fixture } from './rooms-fixtures/service.mjs'
import { fakeSeats, post } from './rooms-fixtures/seats.mjs'

function rooms(t, x) {
  const seats = fakeSeats(), reads = []
  const projectSource = {
    home: join(x.root, 'home'),
    places: () => [...x.all.values()].map(p => ({ id: 'place-' + p.id, repoId: p.id, root: p.path, name: p.displayName })),
    rulings(id) { reads.push(id); return x.tasks.roomRulings(id) }
  }
  const open = () => fixture(t, { db: join(x.root, 'rooms.sqlite'), seats, projectSource, ids: randomUUID })
  async function link({ service: s, create }, project) {
    const { id: groupId, revision } = await create()
    const { choices } = await s.project({ groupId, choices: true })
    const { key } = choices.find(c => c.path === project.path)
    await s.project({ groupId, key, revision, rulings: true }, true)
    return s.list().find(g => g.id === groupId)
  }
  return { open, link, seats, reads }
}

async function approve(x, project, n) {
  await x.ask('tasks.start', { project, id: 'T1', title: project + ' title', text: 'Implement it',
    acceptance: project + ' v1', limits: project + ' only', seat: 'claude' })
  const cand = await deliver(x, await handed(x, n), '// good ' + project + '\n')
  const check = async () => (await x.cards('T1', project)).findLast(c => c.type === 'check')
  await until(async () => (await check())?.state === 'passed', 'local check passed')
  const about = { project, task: 'T1', cand, seen: [], check: (await check()).id }
  await x.ask('tasks.judge', { ...about, id: 'approved', text: project + ' accepted', verdict: 'PASS', judged: null })
  return about
}

function both(attempts, group, project, texts) {
  assert.deepEqual(attempts.map(a => a.origin.botId).sort(), ['1', '2'])
  const [a, b] = attempts
  assert.equal(a.origin.groupId, group.id)
  assert.equal(b.origin.groupId, group.id)
  assert.equal(a.origin.messageId, b.origin.messageId)
  assert.equal(a.body, b.body)
  const shared = JSON.parse(a.body.split('\n\nCurrent message from the room owner:\n')[0].split('\n').at(-1))
  assert.equal(shared.project, project.path)
  const rows = shared.currentRulings
  assert.deepEqual(rows.map(r => r.text), texts)
  for (const row of rows) {
    assert.equal(row.task, 'T1')
    assert.equal(row.title, project.id + ' title')
    assert.equal(row.limits, project.id + ' only')
  }
  return rows
}

test('each room post freezes the selected live ledger, even when one delivery outlasts a change of verdict', async t => {
  const root = place(t), one = made(root, 'one'), two = made(root, 'two')
  const x = await boot(t, { root, projects: [one, two], checks: ['grep -q good sum.mjs'] })
  const answer = await approve(x, 'one', 1), other = await approve(x, 'two', 2)
  const { open, link, seats, reads } = rooms(t, x)
  const first = open(), a = await link(first, one), b = await link(first, two)
  reads.length = 0
  seats.waiting.add('2')
  await post(first.service, a, 1, '@Aster @Birch read')
  assert.equal(seats.attempts.length, 1)
  assert.deepEqual(reads, ['one'])
  await first.service.close()
  await x.ask('tasks.judge', { ...answer, id: 'returned', text: 'one returned', verdict: 'FAIL', judged: 'approved' })
  await x.restart()
  seats.waiting.clear()
  const again = open().service
  await again.ready
  assert.deepEqual(reads, ['one'])
  const old = both(seats.attempts, a, one, ['one v1', 'one accepted'])
  assert.deepEqual([old[1].verdict, old[1].candidate], ['PASS', answer.cand])
  await post(again, a, 2, '@Aster @Birch reread')
  const revised = both(seats.attempts.slice(2), a, one, ['one v1', 'one returned'])
  assert.deepEqual([revised[1].verdict, revised[1].candidate], ['FAIL', answer.cand])
  assert.ok(!seats.attempts[2].body.includes('one accepted'))
  await post(again, b, 3, '@Aster @Birch check')
  const separate = both(seats.attempts.slice(4), b, two, ['two v1', 'two accepted'])
  assert.deepEqual([separate[1].verdict, separate[1].candidate], ['PASS', other.cand])
  assert.deepEqual(reads, ['one', 'one', 'two'])
  const target = { project: 'one', task: 'T1', cand: answer.cand }
  await x.ask('tasks.counter', { ...target, id: 'c1', text: 'Check the first line', path: 'sum.mjs', line: 1 })
  await x.ask('tasks.resolveCounter', { ...target, id: 'fixed', ref: 'c1', text: 'one resolved', judged: 'returned' })
  await post(again, a, 4, '@Aster @Birch verify')
  const resolved = both(seats.attempts.slice(6), a, one, ['one v1', 'one returned', 'one resolved'])
  assert.deepEqual([resolved[2].kind, resolved[2].candidate], ['resolution', answer.cand])
  const notes = () => readFileSync(join(root, 'state/meta/one/murcott-rulings.md'), 'utf8')
  const original = notes()
  assert.match(original, /one resolved.*ruling:fixed.*file:sum.mjs:1/)
  await again.close()

  // The owner changes the rule, retiring the previous dispatch and its verdicts.
  await x.tasks.use('one', ({ book }) => book.ledger.append({
    task: 'T1', kind: 'rule', id: 'revision2', prev: 1, rev: 2, void: '*', ref: 'T1', text: 'one v2'
  }))
  await x.restart()
  const last = open().service
  await last.ready
  await post(last, a, 5, '@Aster @Birch final')
  const current = both(seats.attempts.slice(8), a, one, ['one v2'])
  assert.deepEqual([current[0].kind, current[0].revision], ['rule', 2])
  assert.doesNotMatch(seats.attempts[8].body, /one v1|one accepted|one returned|one resolved|two accepted/)
  assert.deepEqual(reads, ['one', 'one', 'two', 'one', 'one'])
  const { rulings } = await x.ask('tasks.rulings', { project: 'one' })
  assert.deepEqual(rulings.map(r => [r.text, r.current]), [
    ['one v1', false], ['one accepted', false], ['one returned', false], ['one resolved', false], ['one v2', true]
  ])
  assert.deepEqual(rulings[3].locations, [{ ref: 'c1', cand: answer.cand, path: 'sum.mjs', line: 1 }])
  assert.ok(notes().startsWith(original))
})

test('explicitly reusing a commit cannot move an old resolution to the new round', t => {
  const dir = join(place(t), 'book'), task = 'T1', cand = 'same'
  init(dir, 'one', 'owner')
  const put = (kind, id, fields, who = 'owner') => append(dir, 'one', who, { task, kind, id, ...fields })
  put('say', 'q', { scope: 'main', text: 'Review' })
  for (const n of [1, 2]) {
    const job = { rev: n, gen: n, job: 'job' + n, seat: 'worker' }
    put('rule', 'r' + n, { prev: n - 1, rev: n, void: '*', ref: 'q', text: 'rule ' + n })
    put('dispatch', 'd' + n, { ...job, role: 'dev', line: 'dev', ...(n === 2 && { reuse: cand }) })
    put('candidate', 'c' + n, { ...job, cand, ref: 'd' + n, text: 'candidate' }, job.seat)
    put('receipt', 'done' + n, { ...job, cand, work: 'DONE', text: 'done' }, job.seat)
    put('counter', 'issue' + n, { cand, ref: 'c' + n, text: 'Check' })
    put('flag', 'fixed' + n, { cand, ref: 'issue' + n, status: 'done', text: 'Checked' })
  }
  const records = openRecords(dir)
  try {
    const rows = rulingsOf({ tasks: () => [task], view: id => show(dir, 'one', id, 'owner') }, records)
    assert.deepEqual(rows.filter(r => r.kind === 'resolution').map(r => [r.id, r.rev, r.round, r.current]),
      [['fixed1', 1, 1, false], ['fixed2', 2, 2, true]])
  } finally { records.close() }
})

test('sharing an unopened project across restarts never starts its task engine', async t => {
  const root = place(t), project = made(root, 'fresh')
  let lookups = 0
  const x = await boot(t, { root, projects: [project], checks: null, programs: async () => { lookups++; return {} } })
  const { open, link, seats, reads } = rooms(t, x)
  const before = readdirSync(join(root, 'state'), { recursive: true })
  const first = open(), group = await link(first, project)
  await post(first.service, group, 1, '@Aster @Birch before')
  both(seats.attempts, group, project, [])
  await first.service.close()
  await x.restart()
  const again = open().service
  await again.ready
  await post(again, group, 2, '@Aster @Birch again')
  both(seats.attempts.slice(2), group, project, [])
  assert.deepEqual(reads, ['fresh', 'fresh', 'fresh'])
  assert.equal(lookups, 0)
  assert.equal(x.backend.terminals.length, 0)
  assert.deepEqual(readdirSync(join(root, 'state'), { recursive: true }), before)
  assert.equal(existsSync(join(project.path, '.meta')), false)
})
