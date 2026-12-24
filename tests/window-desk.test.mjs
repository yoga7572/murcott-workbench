import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createDesk } from '../shell/window/desk.mjs'

const ORIGIN = 'http://127.0.0.1:4321'
function desk({ focused = false, visible = true, supported = true, onShow = n => n.emit('show'), openExternal = async () => {}, hidden = false } = {}) {
  const seen = { opened: [], shown: [], badges: [], sent: [], notes: [], window: [], blockers: new Set() }
  class Notification extends EventEmitter {
    static isSupported() { return supported }
    constructor(options) { super(); this.options = options; this.closed = false }
    show() { seen.shown.push(this); onShow(this) }
    close() { this.closed = true; this.emit('close') }
  }
  const window = { isDestroyed: () => false, isFocused: () => focused, isVisible: () => visible, isMinimized: () => true,
    restore: () => seen.window.push('restore'), show: () => seen.window.push('show'), focus: () => seen.window.push('focus'),
    webContents: { send: (...args) => seen.sent.push(args) } }
  let next = 0
  const made = createDesk({ origin: () => ORIGIN, hidden, window: () => window, note: row => seen.notes.push(row), displayMs: 30,
    electron: { Notification, shell: { openExternal: async (...args) => { seen.opened.push(args); return openExternal(...args) } },
      app: { dock: { setBadge: text => seen.badges.push(text) }, focus: () => seen.window.push('app') },
      powerSaveBlocker: { start: type => { seen.blockers.add(++next); assert.equal(type, 'prevent-app-suspension'); return next },
        stop: id => seen.blockers.delete(id), isStarted: id => seen.blockers.has(id) } } })
  return { seen, ...made }
}

test('http and https go to the system browser; everything else is refused with the reason', async () => {
  const { seen, calls } = desk()
  assert.deepEqual(await calls.openExternal('https://example.com/a?b=1#c'), { ok: true })
  assert.deepEqual(await calls.openExternal('http://127.0.0.1:5173/'), { ok: true }, 'a development server of the person')
  assert.deepEqual(seen.opened.map(o => o[0]), ['https://example.com/a?b=1#c', 'http://127.0.0.1:5173/'])
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'vscode://x', 'x-apple.systempreferences:a', 'nonsense', '', null, 7, ORIGIN + '/rpc'])
    assert.equal((await calls.openExternal(url)).ok, false, String(url))
  assert.equal(seen.opened.length, 2)
  const failing = desk({ openExternal: async () => { throw Error('no browser') } })
  assert.deepEqual(await failing.calls.openExternal('https://example.com'), { ok: false, reason: 'no browser' })
})

test('a hidden window does not bring another app to the front', async () => {
  const { seen, calls } = desk({ hidden: true })
  await calls.openExternal('https://example.com')
  assert.deepEqual(seen.opened[0][1], { activate: false })
  assert.deepEqual((desk().calls, (await (async () => { const d = desk(); await d.calls.openExternal('https://e.com'); return d.seen.opened[0][1] })())), { activate: true })
})

test('a notification is delivered once macOS says it is shown, and says so when it is not', async () => {
  const good = desk()
  assert.deepEqual(await good.calls.notify({ id: 'a', title: 'T', body: 'B' }), { delivered: true })
  assert.deepEqual(good.seen.shown[0].options, { title: 'T', body: 'B', silent: false })
  const refused = desk({ onShow: n => n.emit('failed', {}, 'not allowed') })
  assert.deepEqual(await refused.calls.notify({ title: 'T', body: 'B' }), { delivered: false, reason: 'blocked-by-system' })
  assert.equal((await refused.calls.support()).last, 'blocked')
  const silent = desk({ onShow: () => {} })
  assert.deepEqual(await silent.calls.notify({ title: 'T', body: 'B' }), { delivered: false, reason: 'not-displayed' })
  assert.deepEqual(await desk({ supported: false }).calls.notify({ title: 'T', body: 'B' }), { delivered: false, reason: 'not-supported' })
  assert.deepEqual(await good.calls.notify({ title: '', body: 'B' }), { delivered: false, reason: 'invalid-request' })
  assert.ok(good.seen.notes.length && !JSON.stringify(good.seen.notes).includes('"B"'), 'what was said is not written down')
})

test('clicking one brings the window back and tells the page which', async () => {
  const { seen, calls } = desk(), target = { worktreeId: 'w', paneKey: 'p' }
  await calls.notify({ id: 'a', title: 'T', body: 'B', target })
  seen.shown[0].emit('click')
  assert.deepEqual(seen.window, ['restore', 'show', 'app', 'focus'])
  assert.deepEqual(seen.sent, [['murcott-window:notification-click', target]])
})

test('the same news again replaces the banner; what was read is taken away', async () => {
  const { seen, calls } = desk()
  await calls.notify({ id: 'a', title: '1', body: '' }); await calls.notify({ id: 'a', title: '2', body: '' }); await calls.notify({ id: 'b', title: '3', body: '' })
  assert.deepEqual(seen.shown.map(n => n.closed), [true, false, false])
  assert.equal(await calls.dismiss(['a', 'a', 'unknown', 5]), 1)
  assert.deepEqual(seen.shown.map(n => n.closed), [true, true, false])
})

test('in front means shown and focused', async () => {
  assert.equal(await desk({ focused: true }).calls.inFront(), true)
  assert.equal(await desk({ focused: true, visible: false }).calls.inFront(), false)
  assert.equal(await desk().calls.inFront(), false)
})

test('the Dock badge: a count, 99+, and nothing at none', async () => {
  const { seen, calls } = desk()
  for (const n of [3, 100, 0, -1, 'x']) await calls.setBadge(n)
  assert.deepEqual(seen.badges, ['3', '99+', '', '', ''])
})

test('the computer is kept awake once, however often it is asked, and let go', async () => {
  const { seen, calls, close } = desk()
  assert.equal(await calls.keepAwake(true), true); assert.equal(await calls.keepAwake(true), true)
  assert.equal(seen.blockers.size, 1)
  assert.equal(await calls.keepAwake(false), false); assert.equal(seen.blockers.size, 0)
  await calls.keepAwake(true); close(); assert.equal(seen.blockers.size, 0)
})
