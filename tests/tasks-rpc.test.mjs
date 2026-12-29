import './own-home.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { startHost } from '../core/rpc/main.mjs'
import { privateDB } from '../core/host-store.mjs'
import { openTabBook } from '../core/pane/tabs.mjs'
import { asking, boot, deliver, fakeTerminal, gitIn, handed, made, place, seat, until } from './tasks-fixture.mjs'

const P = { project: 'one' }
const START = { ...P, id: 'T1', text: 'Add two numbers', acceptance: 'sum adds', seat: 'claude' }
const refused = (x, method, params, code) => assert.rejects(x.ask(method, params), e => { assert.equal(e.code, code, method + ' -> ' + e.code + ': ' + e.message); return true })
const last = async (x, type, task) => (await x.cards(task)).findLast(c => c.type === type)
const rows = file => readFileSync(file, 'utf8').split('\n').filter(l => l.includes('ruling:'))

test('an interrupted recheck invalidates earlier success and replay until a fresh check completes', async t => {
  const root = place(t), count = join(root, 'attempts')
  const x = await boot(t, { root, checks: ['echo attempt >> ' + count + '; if test "$(wc -l < ' + count + ')" -eq 2; then sleep 30; fi'] })
  await x.ask('tasks.start', START)
  const cand = await deliver(x, await handed(x), 'good\n')
  await until(async () => (await last(x, 'check'))?.state === 'passed')
  const first = await last(x, 'check')
  const again = { ...P, task: 'T1', id: 'again', cand }
  const accept = { ...P, task: 'T1', cand, verdict: 'PASS', id: 'accept', seen: [], judged: null, check: first.id }
  await x.ask('tasks.check', again)
  const attempts = () => readFileSync(count, 'utf8').trim().split('\n').length
  await until(() => attempts() === 2)
  assert.equal((await last(x, 'candidate')).checks.ref, null)
  assert.equal((await last(x, 'check')).stale, 'rerun')
  await refused(x, 'tasks.judge', accept, 'stale')
  await x.restart()
  const c = await last(x, 'candidate')
  assert.equal(c.checks.state, 'interrupted')
  assert.equal(c.checks.ref, null)
  assert.ok(c.actions.includes('check'))
  assert.equal((await last(x, 'check')).stale, 'rerun')
  await refused(x, 'tasks.judge', accept, 'stale')
  await refused(x, 'tasks.check', again, 'stale')
  assert.deepEqual((await x.raw('tasks.check', again)).error.data, { interrupted: true })
  await refused(x, 'tasks.check', { ...again, cand: 'other' }, 'id_conflict')
  assert.equal(attempts(), 2)
  const fresh = { ...again, id: 'fresh' }
  await x.ask('tasks.check', fresh)
  await x.ask('tasks.check', fresh)
  await until(async () => (await last(x, 'check')).id !== first.id)
  await x.restart()
  const latest = await last(x, 'check')
  assert.equal(latest.state, 'passed')
  assert.equal((await last(x, 'candidate')).checks.ref, latest.id)
  await refused(x, 'tasks.check', again, 'stale')
  await x.ask('tasks.check', fresh)
  assert.equal(attempts(), 3)
  await refused(x, 'tasks.judge', accept, 'stale')
  await x.ask('tasks.judge', { ...accept, check: latest.id })
})

test('an interrupted initial check stays interrupted across restarts without repeating the command', async t => {
  const root = place(t), ran = join(root, 'ran')
  const x = await boot(t, { root, checks: ['echo run >> ' + ran + '; sleep 30'] })
  await x.ask('tasks.start', START)
  await deliver(x, await handed(x), 'good\n')
  // Redirection creates the file before echo writes. Interrupt the sleeping
  // check only after the command has actually recorded its first invocation.
  await until(() => existsSync(ran) && readFileSync(ran, 'utf8').includes('run\n'))
  await x.restart()
  await x.restart()
  assert.equal((await last(x, 'candidate')).checks.state, 'interrupted')
  assert.equal(readFileSync(ran, 'utf8'), 'run\n')
})

test('a changed checkout is visible on the exact result and a failed handoff is not working', async t => {
  const root = place(t), gate = join(root, 'finish')
  const x = await boot(t, { root, checks: ['while ! test -f ' + gate + '; do sleep 0.05; done; grep -q good sum.mjs'] })
  await x.ask('tasks.start', START)
  const term = await handed(x), cand = await deliver(x, term, 'good\n')
  await until(async () => (await last(x, 'candidate')).checks.state === 'running')
  const git = gitIn(term.cwd, join(root, 'home'))
  writeFileSync(join(term.cwd, 'sum.mjs'), 'bad\n')
  git('add', 'sum.mjs')
  git('commit', '-qm', 'manual edit')
  writeFileSync(gate, '')
  await until(async () => (await last(x, 'check'))?.state === 'passed')
  await x.restart()
  const result = await last(x, 'check'), candidate = await last(x, 'candidate')
  assert.equal(result.cand, cand)
  assert.equal(result.checkoutAtFinish, 'not_head')
  assert.equal(candidate.checks.checkoutAtFinish, 'not_head')
  assert.equal(candidate.checks.ref, result.id)
  await x.ask('tasks.judge', { ...P, task: 'T1', cand, id: 'return', verdict: 'FAIL', text: 'bring back the change', seen: [], judged: null })
  const previous = git('branch', '--show-current')
  git('switch', '-qc', 'other-work')
  const request = { ...P, task: 'T1', seat: 'claude', role: 'dev', start: true, id: 'd2' }
  await x.ask('tasks.dispatch', request)
  await until(async () => (await last(x, 'dispatch')).fault === 'checkout_failed')
  const task = (await x.ask('tasks.get', { ...P, task: 'T1' })).task
  assert.equal(task.stage, 'todo')
  assert.equal(task.needsMe, true)
  assert.equal(git('branch', '--show-current'), 'other-work')
  assert.equal(x.backend.terminals.length, 1)
  await x.restart()
  await x.ask('tasks.dispatch', request)
  const restored = await x.ask('tasks.get', { ...P, task: 'T1' })
  assert.equal(restored.task.stage, 'todo')
  assert.equal(restored.task.needsMe, true)
  assert.equal((await last(x, 'dispatch')).fault, 'checkout_failed')
  assert.equal(x.backend.terminals.length, 1)
  git('switch', '-q', previous)
  await x.ask('tasks.dispatchOpen', { ...P, ref: 'd2', id: 'try-again' })
  const opened = await last(x, 'dispatch')
  assert.equal(opened.id, 'd2')
  assert.equal(opened.gen, 2)
  assert.notEqual(opened.fault, 'checkout_failed')
  assert.equal(x.backend.terminals.length, 2)
})

test('older task data keeps completed checks and distinguishes plain text from an identical file location', async t => {
  const x = await boot(t)
  await x.ask('tasks.start', START)
  const cand = await deliver(x, await handed(x), 'good\n')
  await until(async () => (await last(x, 'check'))?.state === 'passed')
  const first = await last(x, 'check'), ref = (await last(x, 'candidate')).id
  const text = 'Unexpected time\nat 9:30'
  // Older desktop requests stored the same ledger text for both inputs, but different write receipts.
  const dbFile = await x.tasks.use('one', async ({ book, surface }) => {
    for (const body of [{ id: 'time', cand, text }, { id: 'file', cand, text: 'Unexpected time', path: '9', line: 30 }]) {
      await surface.api.write('/ui/tasks/T1/counter', body, ['cand', 'text', 'path', 'line'], b => {
        book.ledger.append({ id: b.id, kind: 'counter', task: 'T1', cand, ref, text })
        return { task: 'T1' }
      })
    }
    return join(book.ledger.dir, 'app.sqlite')
  })
  await x.tasks.close()
  assert.ok(dbFile.startsWith(join(x.root, 'state') + '/'))
  const database = privateDB(dbFile)
  try { database.exec('DROP TABLE check_runs') } finally { database.close() }
  await x.start()
  const cards = await x.cards()
  assert.equal(cards.find(c => c.type === 'candidate').checks.ref, first.id)
  assert.deepEqual(cards.filter(c => c.type === 'counter').map(c => [c.text, c.path, c.line]),
    [[text, null, null], ['Unexpected time', '9', 30]])
})

test('side questions only target the current Claude dispatch, never write or start a terminal', async t => {
  const backend = fakeTerminal(), create = backend.create, inspect = backend.inspect
  backend.create = async spec => ({ ...await create(spec), created: 456 })
  let program = process.execPath, foreground = 123
  backend.inspect = async h => ({ ...await inspect(h), argv: [program], pid: 123, foreground: { pid: foreground } })
  const shown = []
  const tabs = { openDispatch(t) { shown.push(t.handle); return { tabId:'dispatch', worktree:t.worktree, leafId:'leaf' } } }
  const x = await boot(t, { backend, tabs })
  const { task, dispatch: ref } = await x.ask('tasks.start', START)
  const about = { ...P, task, ref }
  const open = () => x.ask('tasks.openAside', about)
  const verify = () => x.ask('tasks.canAskAside', about)
  assert.equal(await verify(), false, 'no task packet handed over yet')
  const term = await handed(x)
  assert.equal(await verify(), true)
  assert.equal(shown.length, 0)
  await refused(x, 'tasks.openAside', { ...about, text: 'question' }, 'bad_request')
  assert.equal((await open()).tabId, 'dispatch')
  assert.deepEqual(shown, [term.address + '@456'])
  foreground = 345
  assert.equal(await open(), null)
  foreground = 123
  program = '/bin/sh'
  assert.equal(await verify(), false)
  program = process.execPath
  term.status = 'blocked'
  assert.equal(await verify(), false)
  term.status = 'idle'
  const cand = await deliver(x, term, 'good\n')
  assert.equal(await verify(), true, 'the original session can remain after delivery')
  await x.ask('tasks.judge', { ...P, task, cand, id:'return', verdict:'FAIL', text:'try again', seen:[], judged:null })
  await x.ask('tasks.dispatch', { ...P, task, seat:'claude', role:'dev', id:'second' })
  assert.equal(await open(), null, 'even if the earlier terminal is still alive')
  assert.equal(await verify(), false)
  assert.equal(term.typed.length, 1)
  assert.equal(backend.terminals.length, 1)
  assert.equal(shown.length, 1)
  assert.equal((await x.cards()).filter(c=>c.type==='message').length, 1)
})

test('attach only the existing dispatch, once, and never restart its closed terminal as a shell', async t => {
  const root = place(t), path = join(root, 'tabs.sqlite'), backend = fakeTerminal()
  const create = backend.create
  backend.create = async spec => ({ ...await create(spec), created: 123456 })
  let launches = 0
  const terminals = { list: async () => [], create: async () => { launches++; throw Error('no new terminals') } }
  const tabs = await openTabBook({ path, terminals })
  const x = await boot(t, { root, backend, tabs })
  try {
    const { task, dispatch: ref } = await x.ask('tasks.start', START)
    const term = await handed(x)
    const request = { ...P, task, ref }
    await refused(x, 'tasks.openTerminal', { ...request, ref: 'no-such-dispatch' }, 'not_found')
    await refused(x, 'tasks.openTerminal', { ...request, handle: 't2@123456' }, 'bad_request')
    const open = () => x.ask('tasks.openTerminal', request)
    const [a, b] = await Promise.all([open(), open()])
    assert.deepEqual(a, b)
    assert.equal(a.worktree, 'one::' + x.all.get('one').path)
    const { tabs: shown } = tabs.list(a)
    assert.equal(shown.length, 1)
    assert.deepEqual([shown[0].parentTabId, shown[0].leafId], [a.tabId, a.leafId])
    const actual = tabs.lookup(shown[0].terminal)
    assert.deepEqual([actual.handle, actual.cwd], [term.address + '@123456', term.cwd])
    assert.equal(backend.terminals.length, 1)
    assert.equal(term.typed.length, 1)
    term.alive = false
    assert.equal(await open(), null)
    const tail = await x.ask('tasks.terminal', request)
    assert.equal(tail.dispatch, ref)
    assert.equal(tail.state, 'finished')
    assert.doesNotMatch(tail.lines.join(' '), /abcdef123456/)
  } finally { tabs.close() }
  const restarted = await openTabBook({ path, terminals })
  try {
    assert.equal(restarted.listAll().snapshots.flatMap(s => s.tabs).length, 0)
    assert.equal(launches, 0)
  } finally { restarted.close() }
})

test('a manual preview opens an empty shell at the exact candidate and protects it against release', async t => {
  const opened = []
  const tabs = await openTabBook({ path: ':memory:', terminals: { list: async () => [], inspect: async () => ({ alive: false }),
    async create(options) { opened.push(options); return { handle: 't2@456' } } } })
  t.after(() => tabs.close())
  const x = await boot(t, { tabs })
  const { task, dispatch } = await x.ask('tasks.start', START)
  const term = await handed(x), cand = await deliver(x, term, 'preview\n')
  await until(async () => (await last(x, 'check'))?.state === 'passed')
  const request = { ...P, task, cand }
  const file = join(term.cwd, 'sum.mjs')
  writeFileSync(file, 'changed\n')
  await refused(x, 'tasks.openPreview', request, 'tree_dirty')
  await refused(x, 'tasks.openPreview', { ...request, cwd: '/' }, 'bad_request')
  assert.equal(opened.length, 0)
  writeFileSync(file, 'preview\n')
  const open = () => x.ask('tasks.openPreview', request)
  const [a, b] = await Promise.all([open(), open()])
  assert.deepEqual(a, b)
  assert.equal(opened.length, 1)
  assert.deepEqual([opened[0].cwd, opened[0].argv, opened[0].env], [term.cwd, undefined, undefined])
  await x.ask('tasks.judge', { ...request, id: 'j1', verdict: 'FAIL', text: 'return', seen: [], judged: null })
  await refused(x, 'tasks.dispatchRelease', { ...P, ref: dispatch, id: 'keep' }, 'tree_in_use')
  assert.equal((await tabs.settleEnded(a)).closed, true)
  await x.ask('tasks.dispatchRelease', { ...P, ref: dispatch, id: 'release' })
  await refused(x, 'tasks.openPreview', request, 'already_released')
})

test('one round after another: start, deliver, check, object, send back, accept', async t => {
  const x = await boot(t, { checks: ['grep -q good sum.mjs'] })
  assert.deepEqual((await x.ask('tasks.state', P)).setup, [])
  assert.deepEqual(await x.ask('tasks.start', START), { task: 'T1', dispatch: 'T1.dispatch' })
  // Editing project settings does not silently replace a dispatch's agreed checks.
  await x.ask('tasks.settings', { ...P, checks: ['grep -q good sum.mjs', 'test -f sum.mjs'] })
  const cand = await deliver(x, await handed(x), 'bad\n')
  await until(async () => (await last(x, 'check'))?.state === 'failed', 'the host ran the checks itself')
  const card = await last(x, 'candidate')
  assert.deepEqual(card.checks.commands, ['grep -q good sum.mjs'])
  assert.deepEqual([card.cand, card.receipt.work, card.files], [cand, 'DONE', 1])
  assert.equal((await x.ask('tasks.get', { ...P, task: 'T1' })).task.stage, 'deciding')
  const files = await x.ask('tasks.candidateFiles', { ...P, task: 'T1', cand })
  assert.deepEqual(files, { base: x.all.get('one').git('rev-parse', 'HEAD'), cand, total: 1, truncated: false, files: [{ path: 'sum.mjs', status: 'M', adds: 1, dels: 1 }] })
  await refused(x, 'tasks.candidateFiles', { ...P, task: 'T1', cand: 'f'.repeat(40) }, 'not_found')
  const diff = await x.ask('tasks.candidateDiff', { ...P, task: 'T1', cand })
  assert.equal(diff.base, files.base)
  assert.deepEqual(diff.files[0].hunks[0].lines.at(-1), { k: '+', n: 1, o: null, t: 'bad' })

  // What the person did not see on the screen stops a verdict.
  const about = { ...P, task: 'T1', cand }
  await x.ask('tasks.counter', { ...about, id: 'c1', text: 'says bad', path: 'my dir/sum.mjs', line: 1 })
  await refused(x, 'tasks.counter', { ...about, id: 'c2', text: 'x', line: 1 }, 'bad_request')
  const counter = await last(x, 'counter')
  assert.deepEqual([counter.path, counter.line, counter.open], ['my dir/sum.mjs', 1, true])
  await refused(x, 'tasks.judge', { ...about, id: 'j0', verdict: 'PASS', text: 'ok', seen: [], judged: null }, 'stale')
  await refused(x, 'tasks.judge', { ...about, id: 'j0', verdict: 'PASS', check: card.checks.ref, seen: ['c1'], judged: null }, 'stale')
  await refused(x, 'tasks.judge', { ...about, id: 'j0', verdict: 'FAIL', text: '', seen: ['c1'], judged: null }, 'bad_request')
  await refused(x, 'tasks.judge', { ...about, id: 'j0', verdict: 'FAIL', text: 'no', seen: ['c1'], judged: 'other' }, 'stale')
  await x.ask('tasks.judge', { ...about, id: 'j1', verdict: 'FAIL', text: 'must say | good\nplease', seen: ['c1'], judged: null })
  assert.equal((await x.ask('tasks.get', { ...P, task: 'T1' })).task.stage, 'returned')

  await x.ask('tasks.dispatch', { ...P, task: 'T1', id: 'd2', seat: 'claude', role: 'dev', start: true })
  await refused(x, 'tasks.judge', { ...about, id: 'j2', verdict: 'PASS', text: 'ok', seen: ['c1'], judged: 'j1' }, 'replaced')
  const term = await handed(x, 2)
  assert.equal(term.cwd, x.backend.terminals[0].cwd, 'the second round goes on in the same working copy')
  const packet = await seat(term, ['packet'])
  assert.match(packet.out, /says bad\nat "my dir\/sum\.mjs":1/); assert.match(packet.out, /Returned by the owner: must say/)
  const next = await deliver(x, term, 'good\n')
  await until(async () => (await last(x, 'check'))?.cand === next)
  assert.equal((await last(x, 'check')).state, 'passed')
  assert.deepEqual((await last(x, 'check')).results.map(r => r.command), ['grep -q good sum.mjs', 'test -f sum.mjs'])
  const accept = { ...P, task: 'T1', id: 'j3', cand: next, verdict: 'PASS', text: 'yes', seen: [], judged: null }
  const check = (await last(x, 'check')).id
  await refused(x, 'tasks.judge', { ...accept, check, seen:['c1'] }, 'stale')
  const resolve = { ...P, task: 'T1', cand: next, ref: 'c1', id: 'resolve1', judged:null, text:'Line 1 is now good, verified by grep.' }
  await refused(x, 'tasks.resolveCounter', {...resolve, text:'   '}, 'bad_request')
  await refused(x, 'tasks.resolveCounter', {...resolve, cand}, 'replaced')
  await refused(x, 'tasks.resolveCounter', {...resolve, judged:'old'}, 'stale')
  await x.ask('tasks.resolveCounter',resolve)
  await x.ask('tasks.resolveCounter',resolve)
  assert.equal((await last(x,'counter')).open,false)
  assert.equal((await last(x,'counter')).resolution.text,resolve.text)
  assert.equal((await last(x,'counter')).resolution.cand,next)
  await refused(x, 'tasks.judge', { ...accept, check: card.checks.ref }, 'stale')
  await x.ask('tasks.judge', { ...accept, check: (await last(x, 'check')).id })
  const after = await x.ask('tasks.state', P)
  assert.deepEqual(after.tasks.map(t => [t.id, t.stage, t.needsMe]), [['T1', 'accepted', false]])

  const { rulings } = await x.ask('tasks.rulings', { ...P, task: 'T1' })
  assert.deepEqual(rulings.map(r => [r.id, r.kind, r.verdict, r.current, r.cand]),
    [['T1.rule', 'rule', null, true, null], ['j1', 'judge', 'FAIL', false, cand], ['resolve1','resolution',null,true,next], ['j3', 'judge', 'PASS', true, next]])
  await refused(x, 'tasks.rulings', { ...P, task: 'T9' }, 'not_found')
  const file = join(x.root, 'state/meta/one/murcott-rulings.md'), text = readFileSync(file, 'utf8')
  assert.equal(rows(file).length, 4)
  assert.ok(text.includes(resolve.text) && text.includes('counter:c1') && text.includes('check:'+check))
  assert.match(text, /退回（第 1 輪） \| must say \\\| good<br>please \|/)

  // Everything is there again after the host was away, and nothing is written twice.
  const before = [after, await x.ask('tasks.get', { ...P, task: 'T1' })]
  await x.restart()
  assert.deepEqual([await x.ask('tasks.state', P), await x.ask('tasks.get', { ...P, task: 'T1' })], before)
  assert.equal(readFileSync(file, 'utf8'), text)
  assert.ok(x.events.length && x.events.every(e => e.type === 'tasksChanged' && e.project === 'one'))
  assert.deepEqual(x.logs, [])
})

test('the same request twice is one; the same id for something else is refused', async t => {
  const x = await boot(t), first = await x.ask('tasks.start', START)
  assert.deepEqual(await x.ask('tasks.start', START), first)
  await refused(x, 'tasks.start', { ...START, text: 'Something else' }, 'id_conflict')
  assert.equal(x.backend.terminals.length, 1)
  const say = { ...P, task: 'T1', id: 's1', text: 'a side question', to: 'claude', mode: 'aside' }
  await x.ask('tasks.say', say); await x.ask('tasks.say', say)
  await x.restart(); await x.ask('tasks.say', say)
  assert.equal((await x.cards()).filter(c => c.id === 's1').length, 1)
})

test('what a method refuses goes out with its own code and details, never as a fault of the host', async t => {
  const x = await boot(t)
  await x.ask('tasks.start', START)
  const D = { ...P, task: 'T1' }
  for (const [method, params, code] of [
    ['tasks.state', undefined, 'bad_request'], ['tasks.state', {}, 'bad_request'], ['tasks.state', { project: 'gone' }, 'repo_not_found'],
    ['tasks.state', { ...P, more: 1 }, 'bad_request'], ['tasks.get', { ...P, task: 'T9' }, 'not_found'], ['tasks.get', P, 'bad_request'],
    ['tasks.start', { ...START, id: undefined }, 'bad_request'], ['tasks.start', { ...START, id: 'T2', seat: 'codex' }, 'bad_request'],
    ['tasks.start', { ...START, id: 'T2', locale: 'en' }, 'bad_request'],
    ['tasks.say', { ...D, id: 'x', text: '' }, 'bad_request'], ['tasks.dispatch', { ...D, id: 'x', seat: 'claude', role: 'dev' }, 'in_progress'],
    ['tasks.dispatch', { ...D, id: 'x', seat: 'claude', role: 'review', target: 'a' }, 'bad_request'],
    ['tasks.counter', { ...D, id: 'x', cand: 'a', text: 'x' }, 'not_found'], ['tasks.check', { ...D, id: 'x', cand: 'a' }, 'not_found'],
    ['tasks.judge', { ...D, id: 'x', cand: 'a', verdict: 'PASS', seen: [], judged: null }, 'not_found'],
    ['tasks.dispatchOpen', { ...P, ref: 'nope', id: 'x' }, 'not_found'], ['tasks.dispatchSend', { ...P, ref: 'T1.dispatch', id: 'x' }, 'not_idle'],
    ['tasks.dispatchRelease', { ...P, ref: 'T1.dispatch', id: 'x' }, 'no_verdict'], ['tasks.recycleEmpty', { ...P, id: 'x', items: [] }, 'bad_request'],
    ['tasks.settings', { ...P, checks: [] }, 'bad_request'], ['tasks.settings', { project: 'gone' }, 'repo_not_found']
  ]) await refused(x, method, params, code)
  const r = await x.raw('tasks.dispatch', { ...D, id: 'x', seat: 'claude', role: 'dev' })
  assert.deepEqual(r.error.data, { seat: 'Claude Code', n: 1 })
})

test('a dispatch can be opened, sent and its working copy released step by step', async t => {
  const x = await boot(t)
  await x.ask('tasks.start', START)
  const cand = await deliver(x, await handed(x), 'one\n')
  await until(async () => (await last(x, 'check'))?.cand === cand)
  await x.ask('tasks.check', { ...P, task: 'T1', id: 'k', cand })
  await until(async () => (await x.cards()).filter(c => c.type === 'check').length === 2)
  await x.ask('tasks.judge', { ...P, task: 'T1', id: 'j1', cand, verdict: 'FAIL', text: 'again', seen: [], judged: null })
  await x.ask('tasks.dispatch', { ...P, task: 'T1', id: 'd2', seat: 'claude', role: 'dev' })
  assert.equal(x.backend.terminals.length, 1, 'without start it only stands in the record')
  assert.equal((await x.ask('tasks.get', { ...P, task: 'T1' })).task.stage, 'todo')
  assert.deepEqual(await x.ask('tasks.dispatchOpen', { ...P, ref: 'd2', id: 'o' }), { dispatch: 'd2' })
  const term = x.backend.terminals[1]; term.status = 'idle'
  await until(async () => (await last(x, 'dispatch')).actions.includes('send'))
  await x.ask('tasks.dispatchSend', { ...P, ref: 'd2', id: 's' })
  const next = await deliver(x, term, 'two\n')
  await until(async () => (await last(x, 'check'))?.cand === next)
  await x.ask('tasks.judge', { ...P, task: 'T1', id: 'j2', cand: next, verdict: 'PASS', text: '', seen: [], judged: null, check: (await last(x, 'check')).id })
  // Nobody watches a project where all is decided, and the state is fresh all the same.
  const looks = x.backend.looks
  await new Promise(r => setTimeout(r, 2500))
  assert.ok(x.backend.looks - looks <= 1, 'the terminals are left alone')
  term.alive = false
  assert.equal((await x.ask('tasks.state', P)).worktrees.held[0].release, true)
  await x.ask('tasks.dispatchRelease', { ...P, ref: 'd2', id: 'r', ignored: 0 })
  assert.equal(existsSync(term.cwd), false)
  const { items } = await x.ask('tasks.recycle', P)
  assert.deepEqual(items.map(i => [i.ref, i.role]), [['d2', 'dev']])
  assert.deepEqual(await x.ask('tasks.recycleEmpty', { ...P, id: 'e', items: [items[0].id] }), { emptied: 1 })
  assert.deepEqual((await x.ask('tasks.recycle', P)).items, [])
})

test('what is missing is said in the state, and stops new work with the same code', async t => {
  const root = place(t), plain = { ...made(root, 'plain', { git: false }), kind: 'folder' }
  const x = await boot(t, { root, projects: [made(root, 'one'), plain], checks: null })
  const codes = async project => (await x.ask('tasks.state', { project })).setup.map(s => s.code)
  assert.deepEqual(await codes('one'), ['no_checks'])
  await refused(x, 'tasks.start', START, 'no_checks')
  assert.deepEqual((await x.ask('tasks.state', P)).tasks, [])
  const state = await x.ask('tasks.state', { project: 'plain' })
  assert.deepEqual([state.available, state.setup[0].code, state.tasks], [false, 'not_a_git_repository', []])
  for (const [method, more] of [['tasks.start', START], ['tasks.get', { task: 'T1' }], ['tasks.rulings', {}], ['tasks.settings', { checks: ['true'] }]])
    await refused(x, method, { ...more, project: 'plain' }, 'not_a_git_repository')
  assert.deepEqual(await x.ask('tasks.settings', P), { project: 'one', checks: [], base: 'HEAD' })
  assert.deepEqual(await x.ask('tasks.settings', { ...P, checks: ['true'], base: 'main' }), { project: 'one', checks: ['true'], base: 'main' })
  assert.deepEqual(await codes('one'), [], 'a running engine takes the change over')
  await x.ask('tasks.settings', { ...P, base: 'gone' })
  assert.deepEqual(await codes('one'), ['base_missing'])
  await refused(x, 'tasks.start', START, 'base_missing')
})

test('without a terminal backend or a CLI the record can still be read', async t => {
  let programs = {}, now = Date.now()
  const x = await boot(t, { backend: null, programs: async () => ({ path: '/usr/bin', programs }), clock: () => now })
  assert.deepEqual((await x.ask('tasks.state', P)).setup.map(s => s.code), ['no_seat', 'no_terminal_backend'])
  await refused(x, 'tasks.start', START, 'no_seat')
  // A CLI installed later is found without a restart.
  programs = { claude: process.execPath }; now += 60_000
  assert.deepEqual((await x.ask('tasks.state', P)).seats.map(s => s.id), ['claude'])
  await refused(x, 'tasks.start', START, 'terminal_unreachable')
})

test('two projects have ledgers, checks and rulings of their own, and their seats one socket', async t => {
  const root = place(t), x = await boot(t, { root, projects: [made(root, 'one'), made(root, 'two')] })
  await x.ask('tasks.start', START)
  await x.ask('tasks.start', { ...START, project: 'two', text: 'Other work' })
  const [a, b] = x.backend.terminals
  assert.equal(a.env.MURCOTT_SOCKET, b.env.MURCOTT_SOCKET)
  assert.deepEqual([a.env.MURCOTT_PROJECT, b.env.MURCOTT_PROJECT], ['one', 'two'])
  await handed(x, 1); await handed(x, 2)
  const cand = await deliver(x, b, 'two\n')
  assert.equal((await x.cards('T1', 'two')).find(c => c.type === 'candidate').cand, cand)
  assert.equal((await x.cards('T1', 'one')).some(c => c.type === 'candidate'), false)
  assert.notEqual((await seat({ cwd: a.cwd, env: { ...a.env, MURCOTT_PROJECT: 'two' } }, ['packet'])).code, 0, 'a seat has no way into the other project')
  await until(async () => (await x.cards('T1', 'two')).some(c => c.type === 'check'))
  await x.ask('tasks.judge', { project: 'two', task: 'T1', id: 'j', cand, verdict: 'PASS', text: '', seen: [], judged: null, check: (await x.cards('T1', 'two')).findLast(c => c.type === 'check').id })
  assert.deepEqual((await x.ask('tasks.rulings', P)).rulings.map(r => r.id), ['T1.rule'])
  assert.equal((await x.ask('tasks.rulings', { project: 'two' })).rulings.length, 2)
  x.all.delete('two')
  await refused(x, 'tasks.state', { project: 'two' }, 'repo_not_found')
  assert.equal((await x.ask('tasks.state', P)).tasks.length, 1)
})

test('a seat delivers after a restart before anybody opened the page, and the host checks it', async t => {
  const x = await boot(t)
  await x.ask('tasks.start', START)
  const term = await handed(x)
  await x.restart()
  const cand = await deliver(x, term, 'later\n')
  // Asked for nothing until the host has worked by itself.
  const from = x.events.length
  await until(() => x.events.length > from, 'the project is watched again')
  await until(async () => (await last(x, 'check'))?.cand === cand)
  assert.ok((await last(x, 'candidate')).at, 'its time was noted')
})

test('task limits and original line references follow the relevant decision across restarts', async t => {
  const root = place(t), one = made(root, 'one'), meta = join(one.path, '.meta')
  mkdirSync(meta)
  const x = await boot(t, { root, projects: [one] })
  const limits = 'Leave the sales data alone.\nDo not edit invoices.'
  await x.ask('tasks.start', { ...START, limits })
  const term = await handed(x)
  const packet = (await seat(term, ['packet'])).out
  assert.ok(packet.includes(limits))
  assert.ok(packet.includes('Do not push.'))
  const cand = await deliver(x, term, 'good\n')
  await until(async () => (await last(x, 'check'))?.state === 'passed')
  const about = { ...P, task: 'T1', cand }
  await x.ask('tasks.counter', { ...about, id: 'c1', path: 'sum.mjs', line: 1, text: 'Show evidence' })
  await x.ask('tasks.resolveCounter', { ...about, id: 'fixed', ref: 'c1', text: 'Verified the first line', judged: null })
  const reason = 'The output matches the agreed quantity.'
  await x.ask('tasks.judge', { ...about, id: 'approved', check: (await last(x, 'check')).id,
    verdict: 'PASS', seen: [], judged: null, text: reason })
  const file = join(meta, 'murcott-rulings.md')
  const history = rows(file)
  assert.equal(history.length, 3)
  assert.ok(history[0].includes('Leave the sales data alone.'))
  for (const row of history.slice(1)) assert.ok(row.includes('sum.mjs:1'))
  assert.ok(history[2].includes(reason))
  await x.restart()
  assert.deepEqual(rows(file), history)
  assert.equal((await last(x, 'rule')).limits, limits)
  const ruling = await last(x, 'judge')
  assert.equal(ruling.text, reason)
  assert.equal(ruling.scope, 'candidate')
  assert.deepEqual(ruling.locations, [{ ref: 'c1', cand, path: 'sum.mjs', line: 1 }])
  await x.ask('tasks.judge', { ...about, id: 'return', verdict: 'FAIL', seen: [], judged: 'approved', text: 'Change the output' })
  await x.ask('tasks.dispatch', { ...P, task: 'T1', role: 'dev', seat: 'claude', id: 'next', start: true })
  const next = (await seat(await handed(x, 2), ['packet'])).out
  assert.ok(next.includes(limits) && next.includes('Change the output'))
  assert.ok(!next.includes(reason))
  await x.ask('tasks.start', { ...START, id: 'unrelated' })
  assert.ok(!(await seat(await handed(x, 3), ['packet'])).out.includes(limits))
})

test('rulings go to the notes .meta names, after what is there; a failure stops no ruling and is said', async t => {
  const root = place(t), one = made(root, 'one'), notes = join(root, 'notes'), file = join(notes, 'murcott-rulings.md')
  mkdirSync(notes); symlinkSync(notes, join(one.path, '.meta')); writeFileSync(join(notes, 'other.md'), 'mine')
  writeFileSync(file, 'written by hand, no line end')
  const x = await boot(t, { root, projects: [one] })
  await x.ask('tasks.start', { ...START, acceptance: 'token=abcdef1234567890abcdef works' })
  assert.match(readFileSync(file, 'utf8'), /^written by hand, no line end\n\| /)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /abcdef1234567890/, 'what looks like a key stays out of shared notes')
  const cand = await deliver(x, await handed(x), 'one\n')
  chmodSync(file, 0o400)
  await until(async () => (await last(x, 'check'))?.cand === cand)
  await x.ask('tasks.judge', { ...P, task: 'T1', id: 'j1', cand, verdict: 'FAIL', text: 'no', seen: [], judged: null })
  const gap = (await x.ask('tasks.state', P)).setup.find(s => s.code === 'rulings_unwritten')
  assert.deepEqual([gap.path, gap.n, gap.why], [file, 1, 'EACCES'])
  chmodSync(file, 0o600)
  assert.deepEqual((await x.ask('tasks.state', P)).setup, [], 'it is made up for as soon as it can be')
  assert.equal(rows(file).length, 2)
  // A link in its place could lead anywhere.
  unlinkSync(file); symlinkSync(join(notes, 'other.md'), file)
  await x.ask('tasks.judge', { ...P, task: 'T1', id: 'j2', cand, verdict: 'PASS', text: 'yes', seen: [], judged: 'j1', check: (await last(x, 'check')).id })
  assert.equal((await x.ask('tasks.state', P)).setup[0].why, 'ELOOP')
  assert.equal(readFileSync(join(notes, 'other.md'), 'utf8'), 'mine')
  assert.equal((await x.ask('tasks.rulings', P)).rulings.at(-1).replaces, 'j1')
  assert.deepEqual((await x.cards()).filter(c => c.type === 'judge').map(c => [c.id, c.current, c.replaces]),
    [['j1', false, null], ['j2', true, 'j1']])
})

test('an accepted result must be returned explicitly before new objections, retaining the old decision', async t => {
  const x = await boot(t)
  await x.ask('tasks.start', START)
  const cand = await deliver(x, await handed(x), 'good\n')
  await until(async () => (await last(x,'check'))?.cand === cand)
  const about = {...P,task:'T1',cand}
  const check = (await last(x,'check')).id
  const pass = {...about,id:'accept',seen:[],judged:null,verdict:'PASS',text:'Reviewed the output',check}
  await x.ask('tasks.judge',pass)
  const counter = {...about,id:'late',text:'Unexpected time\nat 9:30'}
  await refused(x,'tasks.counter', counter, 'stale')
  assert.ok(!(await last(x,'candidate')).actions.includes('counter'))
  const reason='The evening case was missing.'
  await x.ask('tasks.judge',{...about,id:'return',seen:[],judged:'accept',verdict:'FAIL',text:reason})
  await x.ask('tasks.counter',counter)
  await x.restart()
  const c=await last(x,'counter')
  assert.deepEqual([c.open,c.text,c.path,c.line],[true,counter.text,null,null])
  const {rulings}=await x.ask('tasks.rulings',P)
  assert.deepEqual(rulings.slice(-2).map(r=>[r.id,r.version,r.text,r.current,r.replaces,r.check]),
    [['accept',1,pass.text,false,null,check],['return',2,reason,true,'accept',null]])
  await refused(x,'tasks.judge',{...pass,id:'again',seen:['late'],judged:'return'},'stale')
})

test('an unresolved issue two rounds back stays in the next packet and cannot leak to a different task', async t => {
  const x = await boot(t)
  await x.ask('tasks.start', START)
  const d={...P, task:'T1'}
  const one = await deliver(x, await handed(x), 'BAD\n')
  const issue = 'The implementation still includes BAD'
  await x.ask('tasks.counter',{...d,cand:one,id:'first',text:issue})
  const redo = async (cand,n) => {
    await until(async () => (await last(x,'check'))?.cand === cand)
    await x.ask('tasks.judge',{...d,id:'back'+n,cand,verdict:'FAIL',text:'Please fix this',seen:['first'],judged:null})
    await x.ask('tasks.dispatch',{...d,id:'d'+n,seat:'claude',role:'dev',start:true})
    return handed(x,n)
  }
  const two = await deliver(x,await redo(one,2),'BAD again\n')
  const third = await redo(two,3)
  const packet = await seat(third, ['packet'])
  assert.ok(packet.out.includes(issue))
  assert.equal(packet.out.split(issue).length,2)
  const three=await deliver(x,third,'GOOD\n')
  await until(async () => (await last(x,'check'))?.cand === three)
  await refused(x,'tasks.judge',{...d,cand:three,id:'judge3',verdict:'PASS',seen:['first'],judged:null,
    check:(await last(x,'check')).id},'stale')
  await x.ask('tasks.start',{...START,id:'Other'})
  const other=await handed(x,4)
  assert.ok(!(await seat(other,['packet'])).out.includes(issue))
  const another=await deliver(x,other,'Other work\n')
  await until(async () => (await last(x,'check','Other'))?.cand === another)
  await refused(x,'tasks.resolveCounter',{...P,task:'Other',cand:another,id:'resolveWrong',ref:'first',judged:null,text:'wrong task'},'stale')
  await x.ask('tasks.judge',{...P,task:'Other',cand:another,id:'unrelated',verdict:'PASS',seen:[],judged:null,
    check:(await last(x,'check','Other')).id})
  assert.equal((await last(x,'counter')).open,true)
})

test('one damaged ledger leaves the other projects alone', async t => {
  const root = place(t), x = await boot(t, { root, projects: [made(root, 'one'), made(root, 'two')] })
  for (const project of ['one', 'two']) await x.ask('tasks.state', { project })
  await x.tasks.close()
  writeFileSync(join(root, 'state/projects/two/ledger.sqlite'), 'not a database')
  await x.start()
  assert.equal(x.logs.length, 1)
  assert.equal((await x.ask('tasks.state', P)).available, true)
  assert.notEqual(await x.ask('tasks.state', { project: 'two' }).catch(e => e.code), 'handler_error')
})

test('closing ends a check that is running; a second host on the same state says why it cannot', async t => {
  const root = place(t), pidFile = join(root, 'check.pid')
  const x = await boot(t, { root, checks: ['echo $$ > "' + pidFile + '"; sleep 600'] })
  t.after(() => { try { unlinkSync(pidFile) } catch {} })
  await x.ask('tasks.start', START)
  await deliver(x, await handed(x), 'one\n')
  await until(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim())
  const pid = Number(readFileSync(pidFile, 'utf8'))
  const other = await boot(t, { root: x.root, projects: [...x.all.values()], checks: null })
  await refused(other, 'tasks.state', P, 'tasks_unavailable')
  await x.tasks.close()
  await until(() => { try { process.kill(pid, 0); return false } catch { return true } }, 'the check is gone')
  await refused(x, 'tasks.state', P, 'closing')
})

test('the host of the window has the task line, says so, and keeps it from other callers', async t => {
  const root = place(t), one = made(root, 'one')
  for (const dir of ['static', 'demo', 'tape', 'st']) mkdirSync(join(root, dir))
  const started = await startHost({ token: 't', staticDir: join(root, 'static'), demoDir: join(root, 'demo'), tapeDir: join(root, 'tape'), stateDir: join(root, 'st') })
  t.after(() => started.close())
  assert.ok(started.parts.capabilities.includes('tasks.v1'))
  const { ask } = asking(started.host), { repo } = await ask('repo.add', { path: one.path })
  await ask('repo.update', { repo: repo.id, updates: { worktreeBasePath: join(root, 'trees') } })
  assert.deepEqual(await ask('tasks.settings', { project: repo.id, checks: ['true'] }), { project: repo.id, checks: ['true'], base: 'HEAD' })
  const state = await ask('tasks.state', { project: repo.id })
  assert.deepEqual([state.available, state.project.id, state.project.name], [true, repo.id, 'one'])
  assert.ok(state.setup.some(s => s.code === 'no_terminal_backend'))
  assert.equal(readdirSync(join(root, 'trees')).length, 1)
})
