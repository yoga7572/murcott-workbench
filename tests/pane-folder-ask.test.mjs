import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtemp, rm } from 'node:fs/promises'
import { openTabBook } from '../core/pane/tabs.mjs'
import { Op, jsonFrame, decodeFrame, readObject } from '../core/pane/frames.mjs'
import { backend } from './pane-fixtures/backend.mjs'
import { mount } from './pane-fixtures/host.mjs'
import { createFolderAsks, isProtectedFolder, scanVisible } from '../core/pane/folder-ask.mjs'

test('folder comparison uses whole components of either spelling of the home directory', () => {
  const home = '/var/temporary-home', real = '/private' + home
  for (const prefix of [home, real]) {
    for (const suffix of ['Desktop', 'downloads/Here', 'Documents/', 'Library/Mobile Documents/a']) {
      assert.equal(isProtectedFolder(prefix.toUpperCase() + '/' + suffix, home, real), true, suffix)
    }
    for (const suffix of ['Desktop-old', 'Desktop/../else', 'Library/Mobile Documents2']) {
      assert.equal(isProtectedFolder(prefix + '/' + suffix, home, real), false, suffix)
    }
  }
  for (const path of ['/Volumes/disk', '/voLumes/disk/sub']) assert.equal(isProtectedFolder(path, home), true)
  for (const path of ['/Volumes', '/Volumes2/a', 'Desktop/a', null]) assert.equal(isProtectedFolder(path, home), false)
})

test('escape sequences, titles and control strings remain invisible across every split', () => {
  for (const controls of [
    '\x1bc\x1b[2J\x1b[?25l\x1b[12;3H\x1b(B\x1b7\x1b8\r\n\t ',
    '\x1b]0;window title\x07\x1b]2;second\x1b\\',
    '\x1bP1;2qpayload\x1b\\\x1b_private content\x1b\\',
    '\x90payload\x9c\x9b?1049h\x9d2;title\x9c', '\x1bXignored\x1b\\\x1b^private\x1b\\'
  ]) {
    for (let i = 0; i <= controls.length; ++i) {
      const first = scanVisible(controls.slice(0, i))
      assert.equal(first.visible, false)
      const last = scanVisible(controls.slice(i), first.state)
      assert.deepEqual(last, { visible: false, state: 'ground' })
      assert.equal(scanVisible('中', last.state).visible, true)
    }
  }
})

test('a cancelled sequence does not swallow the prompt; a title does not look like one', () => {
  assert.equal(scanVisible('$ ').visible, true)
  assert.equal(scanVisible('\x1b]标题').visible, false)
  assert.equal(scanVisible('\u200b\ufe0f').visible, false)
  assert.equal(scanVisible('\x18😀', 'osc').visible, true)
  assert.equal(scanVisible('\x1b[2J▌').visible, true)
})

const notice = [
  'macOS 正在問你要不要讓 Murcott 讀這個資料夾。',
  '請在螢幕上的詢問按「允許」，終端會自己接著跑。沒看到詢問的話，是 shell 開得比較慢，等一下就好。',
  'macOS is asking whether Murcott may read this folder.',
  'Answer the question on your screen and the terminal goes on by itself. If you see no question, the shell is only slow to start.'
].join('\r\n')
const reset = '\x1bc'
const hinted = f => f.opcode === Op.SnapshotChunk && f.payload.includes(notice)
const ops = frames => frames.map(f => f.opcode)
const data = (f, io) => io.data(Buffer.from(f))

// Use real book and multiplex entry points, but no real clock, subprocess or terminal.
async function rig(t, { cwd = '/Volumes/test/work', platform = 'darwin', path = ':memory:' } = {}) {
  const terminals = backend(), timers = new Map(), resolved = []
  let now = 19, id = 0, tabs, host
  const open = async () => {
    tabs?.close()
    const folderAsks = createFolderAsks({
      platform, clock: () => now, home: '/var/local-fixture',
      resolveHome(p) { resolved.push(p); return '/private' + p },
      setTimer(fn, delay) { const key = ++id; timers.set(key, { due: now + delay, fn }); return key },
      clearTimer: key => timers.delete(key)
    })
    tabs = await openTabBook({ path, terminals, folderAsks, clock: () => now, resolveCwd: () => cwd })
    host = mount(tabs, terminals)
  }
  await open()
  const views = []
  t.after(() => { for (const view of views) view.abort(); tabs.close() })
  function tick(ms) {
    now += ms
    for (const [key, job] of timers) {
      if (job.due <= now) { timers.delete(key); job.fn() }
    }
  }
  const call = (name, p) => host.call(name, p)
  async function view(terminal, ack = true) {
    const mx = host.sub('terminal.multiplex', {})
    views.push(mx)
    await mx.send(jsonFrame(Op.Subscribe, 0, { streamId: 1, terminal, capabilities: { ackOutput: ack ? 1 : 0 } }))
    return {
      initial: terminals.attached.at(-1), events: mx.events,
      frames: () => mx.events.filter(Buffer.isBuffer).map(decodeFrame),
      json: (op, p = {}) => mx.send(jsonFrame(op, 1, p)),
      fence: () => mx.send(jsonFrame(Op.ClaimViewport, 1, {})),
      stop: mx.abort
    }
  }
  return { terminals, timers, resolved, tick, view, call, reopen: open,
    create: async () => (await call('session.tabs.createTerminal', { worktree: 'fixture', title: 'shell' })).tab }
}

test('deadline is measured from launch, resolves only home, sends a dim bilingual display snapshot', async t => {
  const r = await rig(t, { cwd: '/private/VAR/LOCAL-FIXTURE/Library/Mobile Documents/sub' })
  const tab = await r.create()
  r.tick(3200)
  const v = await r.view(tab.terminal)
  r.tick(1799)
  assert.equal(v.frames().some(hinted), false)
  r.tick(1)
  const f = v.frames().slice(-3)
  assert.deepEqual(ops(f), [Op.SnapshotStart, Op.SnapshotChunk, Op.SnapshotEnd])
  assert.equal(readObject(f[0].payload).seq, 0)
  assert.equal(f[1].payload.toString(), reset + '\x1b[2m' + notice + '\x1b[0m')
  assert.equal(v.frames().some(x => x.opcode === Op.Output), false)
  assert.deepEqual([v.initial.writes, v.initial.auto, v.initial.credits], [[], [], []])
  assert.deepEqual(r.resolved, ['/var/local-fixture'])
  assert.equal(r.timers.size, 0)
})

for (const [platform, cwd] of [['darwin', '/Volumes-extra/test'], ['linux', '/Volumes/test']]) {
  test('no notice outside the macOS protected set: ' + platform + ' ' + cwd, async t => {
    const r = await rig(t, { cwd, platform }), tab = await r.create(), v = await r.view(tab.terminal)
    assert.equal(r.timers.size, 0)
    r.tick(10000)
    assert.equal(v.frames().some(hinted), false)
  })
}

test('a split UTF-8 prompt before the deadline prevents any notice, including for later views', async t => {
  const r = await rig(t), tab = await r.create(), v = await r.view(tab.terminal)
  const bytes = Buffer.from('😀')
  r.tick(4998)
  v.initial.data(bytes.subarray(0, 2))
  assert.equal(r.timers.size, 1)
  r.tick(1)
  v.initial.data(bytes.subarray(2))
  assert.deepEqual(v.frames().at(-1).payload, bytes)
  assert.equal(v.frames().at(-1).seq, 2)
  assert.equal(r.timers.size, 0)
  r.tick(10000)
  const late = await r.view(tab.terminal)
  assert.equal(v.frames().some(hinted) || late.frames().some(hinted), false)
})

test('a buffered first repaint is checked before showing an overdue notice', async t => {
  const r = await rig(t), tab = await r.create()
  r.tick(10001)
  r.terminals.greeting = '$'
  const v = await r.view(tab.terminal)
  assert.deepEqual(ops(v.frames()), [Op.SnapshotStart, Op.SnapshotChunk, Op.SnapshotEnd, Op.Output])
  assert.equal(v.frames().at(-1).payload.toString(), '$')
  assert.equal(v.frames().some(hinted), false)
  assert.equal(r.terminals.attached.length, 1)
})

test('controls alone keep the notice; first printable batch triggers full backend replay, not local erasure', async t => {
  const r = await rig(t), tab = await r.create(), v = await r.view(tab.terminal, false), old = v.initial
  const ctrl = ['\x1b]0;', 'caption\x07\x1b[2J', '\x1b[?1049h\x1b[20;20H']
  ctrl.forEach(part => data(part, old))
  assert.deepEqual(old.credits, ctrl.map(x => Buffer.byteLength(x)))
  r.tick(5000)
  assert.equal(hinted(v.frames().at(-2)), true)
  data('\x1b[2J', old)
  assert.equal(hinted(v.frames().at(-2)), true)
  const mark = v.frames().length
  const bytes = Buffer.from('😀')
  old.data(bytes.subarray(0, 2))
  assert.equal(v.frames().length, mark)
  r.terminals.greeting = 'history\r\n😀'
  old.data(bytes.subarray(2))
  data('old callback while queued', old)
  await v.fence()
  const repaint = v.frames().slice(mark)
  assert.deepEqual(ops(repaint), [Op.SnapshotStart, Op.SnapshotChunk, Op.SnapshotEnd, Op.Output])
  assert.equal(repaint[1].payload.toString(), reset)
  assert.equal(repaint[3].payload.toString(), r.terminals.greeting)
  assert.equal(old.detaches, 1)
  assert.equal(r.terminals.attached.length, 2)
  const current = r.terminals.attached[1]
  assert.equal(current.options.history, 5000)
  const rest = Buffer.from('\x1b[32mnext 😀\r\n')
  current.data(rest)
  assert.deepEqual(v.frames().at(-1).payload, rest)
  data('late callback', old)
  assert.deepEqual(v.frames().at(-1).payload, rest)
  assert.deepEqual(old.credits, [...ctrl.map(x => Buffer.byteLength(x)), 4])
  assert.deepEqual(current.credits, [Buffer.byteLength(r.terminals.greeting), rest.length])
  assert.deepEqual(r.terminals.attached.flatMap(x => [...x.writes, ...x.auto]), [])
  assert.equal(v.frames().slice(mark).some(hinted), false)
})

test('ordinary snapshot and notice recovery leave identical backend credit and output sequence', async t => {
  async function trace(hint) {
    const r = await rig(t, { cwd: hint ? '/Volumes/test' : '/fixture' })
    const tab = await r.create(), v = await r.view(tab.terminal), old = v.initial
    const controls = '\x1b[?25l', replay = '好😀'
    data(controls, old)
    r.tick(5000)
    assert.equal(v.frames().some(hinted), hint)
    r.terminals.greeting = replay
    if (hint) data(replay, old)
    else await v.json(Op.SnapshotRequest)
    await v.fence()
    const now = r.terminals.attached.at(-1)
    assert.notEqual(now, old)
    assert.equal(old.detaches, 1)
    await v.json(Op.Ack, { bytes: controls.length })
    assert.deepEqual(old.credits, [])
    assert.deepEqual(now.credits, [])
    await v.json(Op.Ack, { bytes: 6 })
    assert.deepEqual(now.credits, [])
    await v.json(Op.Ack, { bytes: 1 })
    assert.deepEqual(now.credits, [7])
    const out = v.frames().filter(f => f.opcode === Op.Output).map(f => [f.seq, f.payload.toString()])
    assert.deepEqual(out, [[controls.length, controls], [controls.length + 3, replay]])
    return { out, old: old.credits, current: now.credits }
  }
  assert.deepEqual(await trace(true), await trace(false))
})

test('independent viewers, including a late viewer, each repaint once; a split has its own deadline', async t => {
  const r = await rig(t), tab = await r.create(), a = await r.view(tab.terminal)
  r.tick(2100)
  const b = await r.view(tab.terminal)
  const { split } = await r.call('terminal.split', { terminal: tab.terminal, direction: 'vertical' })
  const sibling = await r.view(split.handle)
  r.tick(2900)
  const late = await r.view(tab.terminal)
  for (const v of [a, b, late]) assert.equal(v.frames().filter(hinted).length, 1)
  assert.equal(sibling.frames().some(hinted), false)
  const count = r.terminals.attached.length
  r.terminals.greeting = 'ready'
  data('ready', b.initial)
  await Promise.all([a, b, late].map(v => v.fence()))
  assert.equal(r.terminals.attached.length, count + 3)
  for (const v of [a, b, late]) {
    assert.equal(v.initial.detaches, 1)
    const tail = v.frames().slice(-4)
    assert.deepEqual(ops(tail), [Op.SnapshotStart, Op.SnapshotChunk, Op.SnapshotEnd, Op.Output])
    assert.equal(tail[1].payload.toString(), reset)
    assert.equal(tail[3].payload.toString(), 'ready')
  }
  assert.equal(sibling.initial.detaches, 0)
  r.tick(2099)
  assert.equal(sibling.frames().some(hinted), false)
  r.tick(1)
  assert.equal(sibling.frames().filter(hinted).length, 1)
})

test('a live pane adopted after reopening the actual book is not a new launch', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'folder-ask-'))
  try {
    const r = await rig(t, { path: join(dir, 'book.db') }), tab = await r.create()
    await r.reopen()
    const v = await r.view(tab.terminal)
    r.tick(6000)
    assert.equal(v.frames().some(hinted), false)
    assert.equal(r.timers.size, 0)
    assert.equal(r.terminals.handles.size, 1)
    v.stop()
  } finally { await rm(dir, { recursive: true, force: true }) }
})

for (const reason of ['ended', 'lost', 'unsubscribe', 'disconnect', 'tab-close']) {
  test('timer removed on ' + reason + ' before deadline', async t => {
    const r = await rig(t), tab = await r.create(), v = await r.view(tab.terminal)
    assert.equal(r.timers.size, 1)
    if (reason === 'unsubscribe') await v.json(Op.Unsubscribe)
    else if (reason === 'disconnect') v.stop()
    else if (reason === 'tab-close') {
      // Successful tab closure must not need a later backend close callback.
      r.terminals.kill = async handle => { r.terminals.handles.delete(handle) }
      await r.call('session.tabs.close', { worktree: 'fixture', tabId: tab.parentTabId })
    } else v.initial.finish({ reason })
    assert.equal(r.timers.size, 0)
    r.tick(5001)
    assert.equal(v.frames().some(hinted), false)
  })
}

test('recovery queues behind resize and ahead of the next user input; stale output stays fenced', async t => {
  const r = await rig(t), tab = await r.create(), v = await r.view(tab.terminal)
  const old = v.initial, trace = [], entered = Promise.withResolvers(), release = Promise.withResolvers()
  old.resize = async () => { trace.push('resize'); entered.resolve(); await release.promise }
  const detach = old.detach.bind(old), attach = r.terminals.attach.bind(r.terminals)
  old.detach = () => { trace.push('detach'); detach() }
  r.terminals.attach = async (...args) => { trace.push('attach'); return attach(...args) }
  r.tick(5000)
  const resize = v.json(Op.Resize, { cols: 33, rows: 14 })
  await entered.promise
  r.terminals.greeting = '$'
  data('$', old)
  data('discarded', old)
  const mx = r.call('terminal.send', { terminal: tab.terminal, text: 'x' })
  assert.deepEqual(trace, ['resize'])
  release.resolve()
  await resize
  await mx
  assert.deepEqual(trace, ['resize', 'detach', 'attach'])
  const current = r.terminals.attached[1]
  assert.deepEqual(current.options, { cols: 33, rows: 14, history: 5000 })
  assert.deepEqual([old.writes, old.auto, current.auto], [[], [], []])
  assert.deepEqual(current.writes.map(x => x.toString()), ['x'])
  assert.deepEqual(v.frames().filter(f => f.opcode === Op.Output).map(f => f.payload.toString()), ['$'])
})

test('failed reattach uses the regular stream error and does not print a fallback or send input', async t => {
  const r = await rig(t), tab = await r.create(), v = await r.view(tab.terminal)
  r.tick(5000)
  r.terminals.attach = async () => { throw Error('fixture reattach failed') }
  data('$', v.initial)
  await v.fence()
  assert.equal(v.events.find(e => e.type === 'error').message, 'fixture reattach failed')
  assert.equal(v.events.at(-1).verdict, 'unverifiable')
  assert.equal(v.initial.detaches, 1)
  assert.deepEqual([v.initial.writes, v.initial.auto, v.initial.credits], [[], [], []])
})
