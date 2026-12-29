import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { openTabBook } from '../core/pane/tabs.mjs'
import { projectClaudeLauncher } from '../core/pane/project-claude.mjs'
import { createPaneStreams } from '../core/pane/streams.mjs'
import { Op, jsonFrame } from '../core/pane/frames.mjs'
import { backend } from './pane-fixtures/backend.mjs'

const clean = { reason: 'ended', exitCode: 0 }
async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'project-shell-')), dir = join(root, 'project')
  await mkdir(dir)
  const where = { worktree: 'project::' + dir }, places = [{ id: where.worktree, root: dir }]
  const terminals = backend(), left = [], created = [], events = [], pending = []
  const make = terminals.create
  terminals.create = spec => { created.push(spec); return make(spec) }
  const agents = {
    start() {}, status() { return null }, left(id) { left.push(id) },
    launch({ id }, create) { return create({ argv: ['/fixture/claude'], env: { MURCOTT_SEAT: id } }) }
  }
  const book = await openTabBook({ path: ':memory:', terminals, agents, shell: () => ['/bin/zsh', '-l'],
    projectRoot: key => places.find(p => p.id === key)?.root })
  const launch = projectClaudeLauncher({ tabs: book, places: () => places })
  const request = { ...where, agent: 'claude', presentation: 'background', viewMode: 'terminal',
    clientOperationId: Date.now() + '-' + randomBytes(16).toString('hex') }
  const { terminal } = await launch(request)
  const meta = book.lookup(terminal.handle)
  const wire = createPaneStreams({ terminals, resolve: book.lookup, send: { text: e => events.push(e), binary() {} },
    projectExited: (...args) => {
      const task = book.projectExited(...args)
      pending.push(task)
      return task
    } })
  const sub = streamId => wire.receive(jsonFrame(Op.Subscribe, 0, { streamId, terminal: meta.terminal }))
  await sub(1)
  const done = async (event = clean) => {
    terminals.handles.delete(meta.handle)
    for (const io of terminals.attached) io.finish(event)
    await Promise.all(pending)
  }
  t.after(async () => { wire.close(); book.close(); await rm(root, { recursive: true, force: true }) })
  return { book, root, dir, places, where, terminals, meta, sub, done, left, created, events, pending, launch: () => launch(request) }
}

test('clean exit retains the tab and split, retires the agent and opens one new ordinary shell', async t => {
  const f = await setup(t), { book, meta, where } = f
  book.setProps({ ...where, tabId: meta.parent, customTitle: 'Cedar', color: '#112233', isPinned: true })
  await book.split({ terminal: meta.terminal, direction: 'horizontal' })
  const [original, side] = book.list(where).tabs
  await f.sub(2)
  await f.done()
  const after = book.list(where), [main, sibling] = after.tabs
  assert.equal(f.created.length, 3)
  assert.equal(main.id, original.id)
  assert.equal(main.title, 'Cedar')
  assert.equal(main.isPinned, true)
  assert.equal(main.color, '#112233')
  assert.equal(main.launchAgent, undefined)
  assert.equal(main.projectShellFrom, original.terminal)
  assert.equal(sibling.projectShellFrom, undefined)
  assert.notEqual(main.terminal, original.terminal)
  assert.notEqual(main.incarnationId, original.incarnationId)
  assert.notEqual(main.ptyId, original.ptyId)
  assert.equal(sibling.terminal, side.terminal)
  assert.equal(sibling.isActive, side.isActive)
  assert.equal(sibling.parentLayout.ptyIdsByLeafId[meta.leaf], main.ptyId)
  assert.deepEqual(after.retiredTerminalSurfaces.map(p => p.terminal), [original.terminal])
  assert.deepEqual(f.left, [meta.parent])
  assert.deepEqual(f.created.at(-1).argv, ['/bin/zsh', '-l'])
  assert.equal(f.created.at(-1).env, undefined)
  assert.equal(f.created.at(-1).cwd, f.dir)
  assert.equal(book.lookup(main.terminal).projectClaude, undefined)
  assert.throws(() => book.lookup(meta.terminal), { code: 'terminal_handle_stale' })
  await assert.rejects(f.launch(), { code: 'no_connected_pty' })
  await book.projectExited(meta, clean)
  assert.equal(f.created.length, 3)
})

test('signalled, unknown and lost exits never start a shell or claim a confirmed failure', async t => {
  const f = await setup(t)
  for (const event of [{ reason: 'ended' }, { ...clean, exitCode: -1 }, { ...clean, signal: 15 }, { ...clean, reason: 'lost' }])
    await f.book.projectExited(f.meta, event)
  await f.done({ ...clean, signal: 15 })
  assert.equal(f.created.length, 1)
  assert.equal(f.events.at(-1).verdict, 'exited')
  assert.deepEqual(f.left, [])
})

test('a confirmed nonzero project exit releases the seat once but keeps the failed terminal visible', async t => {
  const f = await setup(t), { book, meta, where } = f
  book.setProps({ ...where, tabId: meta.parent, customTitle: 'Cedar', isPinned: true })
  const original = book.list(where).tabs[0]
  assert.equal(original.launchAgent, 'claude')
  await f.sub(2)
  await f.done({ ...clean, exitCode: 17 })
  const after = book.list(where)
  assert.equal(after.tabs.length, 1)
  const { launchAgent, ...rest } = original
  assert.deepEqual(after.tabs[0], rest)
  assert.equal(book.lookup(meta.terminal).agent, null)
  assert.equal(book.lookup(meta.terminal).projectClaude, undefined)
  assert.equal(after.retiredTerminalSurfaces, undefined)
  assert.equal(f.events.at(-1).verdict, 'exited')
  await book.projectExited(meta, clean)
  await book.closeTab({ ...where, tabId: meta.parent })
  assert.deepEqual(f.left, [meta.parent])
  assert.equal(f.created.length, 1)
})

test('a mismatched or live process cannot lose its seat from a nonzero exit report', async t => {
  const f = await setup(t), event = { ...clean, exitCode: 17 }
  await f.book.projectExited(f.meta, event)
  f.terminals.inspect = async () => ({ alive: false, exit: 0 })
  await f.book.projectExited(f.meta, event)
  f.terminals.inspect = async () => ({ alive: false, exit: 17 })
  await f.book.projectExited({ ...f.meta, incarnationId: 'different' }, event)
  assert.deepEqual(f.left, [])
  assert.equal(f.book.list(f.where).tabs[0].launchAgent, 'claude')
  assert.equal(f.created.length, 1)
})

test('a live process, uncertain status or mismatched terminal identity never triggers a replacement', async t => {
  const { book, meta, terminals, created } = await setup(t)
  await book.projectExited(meta, clean)
  terminals.inspect = async () => ({ alive: null })
  await book.projectExited(meta, clean)
  terminals.inspect = async () => ({ alive: false, exit: 4 })
  await book.projectExited(meta, clean)
  terminals.inspect = async () => ({ alive: false, exit: 0 })
  for (const field of ['worktree','handle','terminal','leaf','parent','ptyId','incarnationId','cwd'])
    await book.projectExited({ ...meta, [field]: 'different' }, clean)
  assert.equal(created.length, 1)
})

test('a direct agent session without the menu marker cannot be converted to a shell', async t => {
  const f = await setup(t)
  const { tab } = await f.book.createTerminal({ ...f.where, agent: 'claude', projectClaude: true })
  const meta = f.book.lookup(tab.terminal)
  assert.equal(meta.projectClaude, undefined)
  f.terminals.handles.delete(meta.handle)
  await f.book.projectExited({ ...meta, projectClaude: true }, clean)
  assert.equal(f.created.length, 2)
})

test('removed and replaced directories are never used for the new shell', async t => {
  const f = await setup(t)
  f.terminals.handles.delete(f.meta.handle)
  const place = f.places.pop()
  await f.book.projectExited(f.meta, clean)
  f.places.push(place)
  await rename(f.dir, join(f.root, 'previous'))
  await mkdir(f.dir)
  await f.done()
  assert.equal(f.created.length, 1)
})

test('an explicit close, even one reporting a clean exit, leaves the tab closed', async t => {
  const f = await setup(t)
  await f.book.closeTab({ ...f.where, tabId: f.meta.parent })
  await Promise.all(f.pending)
  assert.equal(f.created.length, 1)
  assert.deepEqual(f.book.list(f.where).tabs, [])
})

test('an explicit close during shell creation discards precisely the new shell', async t => {
  const f = await setup(t), enter = Promise.withResolvers(), release = Promise.withResolvers()
  const create = f.terminals.create
  f.terminals.create = async spec => { enter.resolve(); await release.promise; return create(spec) }
  const pending = f.done()
  await enter.promise
  await f.book.closeTab({ ...f.where, tabId: f.meta.parent })
  release.resolve()
  await pending
  assert.equal(f.created.length, 2)
  assert.equal(f.terminals.handles.size, 0)
  assert.deepEqual(f.book.list(f.where).tabs, [])
})

test('a failed shell start leaves an exit notice and makes no retry', async t => {
  const f = await setup(t)
  let attempts = 0
  f.terminals.create = async () => { attempts++; throw Error('shell unavailable') }
  await assert.rejects(f.done(), /shell unavailable/)
  assert.equal(attempts, 1)
  assert.equal(f.events.at(-1).verdict, 'exited')
  assert.equal(f.book.list(f.where).tabs[0].terminal, f.meta.terminal)
})
