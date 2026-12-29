import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFirstRun } from '../shell/window/first-run.mjs'

const bounds = { x: 20, y: 30, width: 1200, height: 800 }
const screen = { getDisplayMatching: () => ({ bounds }) }
class Window extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: handler => { this.handler = handler } })
  shows = 0
  focuses = 0
  destroyed = false
  fullscreen = false
  isDestroyed() { return this.destroyed }
  isMinimized() { return false }
  isFullScreen() { return this.fullscreen }
  getBounds() { return bounds }
  show() { this.shows++ }
  focus() { this.focuses++ }
  destroy() { this.destroyed = true; this.emit('closed') }
  setIgnoreMouseEvents(...args) { this.ignore = args }
  setAlwaysOnTop(...args) { this.top = args }
  setBounds(value) { this.bounds = value }
  showInactive() { this.inactive = true }
}

function fixture(t, options = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'first-run-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = options.file ?? path.join(dir, 'first-run.json')
  const owner = new Window()
  const notes = []
  const timers = new Map()
  const create = (more = {}) => createFirstRun({
    screen, file, hidden: false, env: {}, window: () => owner, note: row => notes.push(row),
    setTimeout: (callback, ms) => { const key = Symbol(); timers.set(key, { callback, ms }); return key },
    clearTimeout: key => timers.delete(key), ...options, ...more
  })
  const run = create()
  run.attach(owner)
  const advance = ms => {
    const due = [...timers].filter(([, timer]) => timer.ms === ms)
    assert.equal(due.length, 1)
    for (const [key, timer] of due) { timers.delete(key); timer.callback() }
  }
  return { dir, file, owner, run, notes, timers, create, advance }
}

test('a visible first start is held and records its single claim before replying', t => {
  const { run, file, notes, owner } = fixture(t)
  assert.equal(run.due, true)
  assert.equal(run.show, false)
  assert.equal(existsSync(file), false)
  assert.equal(run.claim(), true)
  const value = JSON.parse(readFileSync(file, 'utf8'))
  assert.equal(value.version, 1)
  assert.equal(new Date(value.seenAt).toISOString(), value.seenAt)
  assert.equal(run.claim(), false)
  assert.equal(owner.shows, 1)
  assert.equal(notes.filter(n => n.claimed).length, 1)
  assert.equal(notes.find(n => n.shown).shown, 'claim-false')
})

test('an existing record, even broken, makes later starts immediately visible', t => {
  const { run, file, create } = fixture(t)
  assert.equal(run.claim(), true)
  const next = create()
  assert.equal(next.due, false)
  assert.equal(next.show, true)
  assert.equal(next.claim(), false)
  writeFileSync(file, 'broken')
  assert.equal(create().due, false)
  assert.equal(create().show, true)
})

test('a hidden run neither claims nor writes, while an explicitly staged hidden run still never shows', t => {
  const hidden = fixture(t, { hidden: true })
  assert.equal(hidden.run.due, false)
  assert.equal(hidden.run.show, false)
  assert.equal(hidden.run.claim(), false)
  assert.equal(existsSync(hidden.file), false)
  const staged = fixture(t, { hidden: true, env: { MURCOTT_FIRST_RUN_STAGE: '1' } })
  assert.equal(staged.run.due, true)
  assert.equal(staged.run.show, false)
  assert.equal(staged.run.claim(), true)
  assert.equal(existsSync(staged.file), true)
  staged.run.cardShown()
  staged.run.toFront()
  assert.equal(staged.owner.shows, 0)
})

test('a file as a parent prevents a record and immediately releases the window', t => {
  const { dir, create, owner, notes } = fixture(t)
  const notDirectory = path.join(dir, 'not-directory')
  writeFileSync(notDirectory, '')
  const run = create({ file: path.join(notDirectory, 'first-run.json') })
  assert.equal(run.due, true)
  assert.equal(run.claim(), false)
  assert.equal(owner.shows, 1)
  assert.equal(notes.filter(n => n.failed === 'could not write').length, 1)
  assert.equal(notes.filter(n => n.shown === 'claim-false').length, 1)
})

for (const [reason, finish] of [
  ['card-shown', ({ run }) => { assert.equal(run.claim(), true); run.cardShown() }],
  ['stage-closed', ({ run, owner }) => { const stage = new Window(); run.layStage(stage, owner); stage.destroy() }],
  ['claim-false', ({ run }) => { assert.equal(run.claim(), true); assert.equal(run.claim(), false) }],
  ['page-failed', ({ owner }) => owner.webContents.emit('did-fail-load', {}, -1, 'failed', '', true)],
  ['page-failed', ({ owner }) => owner.webContents.emit('render-process-gone')],
  ['page-failed', ({ run }) => run.pageFailed()],
  ['load-timeout', ({ owner, advance }) => { owner.webContents.emit('did-finish-load'); advance(15_000) }],
  ['claim-timeout', ({ run, owner, advance }) => {
    owner.webContents.emit('did-finish-load'); assert.equal(run.claim(), true); advance(12_000)
  }]
]) {
  test(`hold releases once by ${reason} even if other completion signals follow`, t => {
    const f = fixture(t)
    finish(f)
    assert.equal(f.owner.shows, 1)
    assert.deepEqual(f.notes.filter(n => n.shown).map(n => n.shown), [reason])
    f.run.cardShown()
    f.run.pageFailed()
    f.run.claim()
    assert.equal(f.owner.shows, 1)
    assert.equal(f.timers.size, 0)
  })
}

test('closing the owner cancels all timers and destroys the stage', t => {
  const { run, owner, timers } = fixture(t)
  const stage = new Window()
  run.layStage(stage, owner)
  owner.webContents.emit('did-finish-load')
  assert.equal(timers.size, 3)
  owner.destroy()
  assert.equal(timers.size, 0)
  assert.equal(stage.destroyed, true)
  assert.equal(owner.shows, 0)
})

test('only the named blank stage gets the unchanged overlay options', t => {
  const { run, owner, create } = fixture(t)
  const request = { frameName: 'murcott-first-run', url: 'about:blank' }
  assert.deepEqual(run.answerWindowOpen(request, owner), {
    action: 'allow', overrideBrowserWindowOptions: {
      ...bounds, show: false, frame: false, transparent: true, backgroundColor: '#00000000',
      hasShadow: false, resizable: false, movable: false, focusable: false, skipTaskbar: true,
      fullscreenable: false, enableLargerThanScreen: true, roundedCorners: false,
      webPreferences: { backgroundThrottling: false, spellcheck: false }
    }
  })
  assert.deepEqual(run.answerWindowOpen({ ...request, frameName: 'elsewhere' }, owner), { action: 'deny' })
  assert.deepEqual(run.answerWindowOpen({ ...request, url: 'https://example.invalid' }, owner), { action: 'deny' })
  owner.fullscreen = true
  assert.deepEqual(run.answerWindowOpen(request, owner), { action: 'deny' })
  owner.fullscreen = false
  assert.deepEqual(create({ hidden: true }).answerWindowOpen(request, owner), { action: 'deny' })
  assert.equal(create({ hidden: true, env: { MURCOTT_FIRST_RUN_STAGE: '1' } }).answerWindowOpen(request, owner).action, 'allow')
  const stage = new Window()
  run.layStage(stage, owner)
  assert.deepEqual(stage.ignore, [true, { forward: true }])
  assert.deepEqual(stage.top, [true, 'modal-panel'])
  assert.deepEqual(stage.bounds, bounds)
  assert.equal(stage.inactive, true)
  assert.deepEqual(stage.handler(), { action: 'deny' })
})

test('a second launch cannot bring the owner to the front during its hold', t => {
  const { run, owner } = fixture(t)
  run.toFront()
  assert.equal(owner.shows, 0)
  assert.equal(owner.focuses, 0)
  assert.equal(run.claim(), true)
  run.toFront()
  assert.equal(owner.shows, 0)
  run.cardShown()
  run.toFront()
  assert.equal(owner.shows, 2)
  assert.equal(owner.focuses, 1)
})
