import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFirstRun } from '../shell/window/first-run.mjs'

const bounds = { x: 20, y: 30, width: 1200, height: 800 }
const screen = { getDisplayMatching: () => ({ bounds }) }

class Window extends EventEmitter {
  webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler() {} })
  destroyed = false
  shows = 0
  hides = 0
  stageShows = 0
  getBounds() { return bounds }
  isDestroyed() { return this.destroyed }
  show() { this.shows++ }
  hide() { this.hides++ }
  showInactive() { this.stageShows++ }
  setIgnoreMouseEvents() {}
  setAlwaysOnTop() {}
  setBounds() {}
  destroy() {
    assert.equal(this.destroyed, false)
    this.destroyed = true
    this.emit('closed')
  }
}

function fixture(t, { hidden = false, seen = false } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'first-run-guard-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'first-run.json')
  if (seen) writeFileSync(file, '{}')
  const owner = new Window()
  const notes = [], timers = new Map()
  let now = 0, nextId = 0
  const run = createFirstRun({
    screen, file, hidden, env: { MURCOTT_FIRST_RUN_STAGE: '1' },
    window: () => owner, note: row => notes.push(row),
    setTimeout(callback, ms) {
      const id = ++nextId
      timers.set(id, { callback, at: now + ms })
      return id
    },
    clearTimeout(id) { timers.delete(id) }
  })
  const advance = time => {
    assert.ok(time >= now)
    for (;;) {
      const due = [...timers].filter(([, timer]) => timer.at <= time)
        .sort((a, b) => a[1].at - b[1].at)[0]
      if (!due) break
      const [id, timer] = due
      now = timer.at
      timers.delete(id)
      timer.callback()
    }
    now = time
  }
  run.attach(owner)
  const listeners = () => [owner, owner.webContents].map(emitter =>
    Object.fromEntries(emitter.eventNames().map(name => [name, emitter.rawListeners(name)])))
  const before = listeners()
  const lay = () => {
    const stage = new Window()
    run.layStage(stage, owner)
    return stage
  }
  const assertRestored = () => {
    assert.deepEqual(listeners(), before)
    assert.equal(timers.size, 0)
  }
  const assertClosedWith = why => assert.deepEqual(notes.filter(n => n.stage === 'closed'),
    why ? [{ step: 'first-run', stage: 'closed', why }] : [])
  const releases = () => notes.filter(n => 'shown' in n || 'released' in n)
  return { owner, run, notes, timers, advance, lay, assertRestored, assertClosedWith, releases, listeners }
}

const navigated = owner => owner.webContents.emit('did-start-navigation', {
  isMainFrame: true, isSameDocument: false
})
const oldNavigated = owner => owner.webContents.emit('did-start-navigation', {}, 'about:blank', false, true)

for (const [name, navigate] of [['event fields', navigated], ['old arguments', oldNavigated]]) {
  test(`main-document navigation (${name}) closes the stage and releases once`, t => {
    const f = fixture(t)
    const stage = f.lay()
    assert.equal(f.run.claim(), true)
    navigate(f.owner)
    assert.equal(stage.destroyed, true)
    assert.equal(f.owner.shows, 1)
    assert.deepEqual(f.releases(), [{ step: 'first-run', shown: 'stage-closed' }])
    f.assertClosedWith('owner-navigated')
    f.assertRestored()
    f.advance(40_000)
    assert.equal(f.owner.shows, 1)
    f.assertClosedWith('owner-navigated')
  })
}

test('same-document or child-frame navigation leaves the stage alone in both signatures', t => {
  const f = fixture(t)
  const stage = f.lay()
  for (const [isMainFrame, isSameDocument] of [[true, true], [false, false]]) {
    // Fields take precedence when redundant arguments disagree.
    f.owner.webContents.emit('did-start-navigation', { isMainFrame, isSameDocument }, 'about:blank', false, true)
    f.owner.webContents.emit('did-start-navigation', {}, 'about:blank', isSameDocument, isMainFrame)
    assert.equal(stage.destroyed, false)
    assert.equal(f.owner.shows, 0)
    assert.deepEqual(f.notes, [])
  }
  stage.destroy()
  f.assertRestored()
  f.assertClosedWith()
})

for (const [why, close] of [
  ['owner-gone', f => f.owner.webContents.emit('render-process-gone')],
  ['stage-gone', (_f, stage) => stage.webContents.emit('render-process-gone')],
  ['owner-navigated', f => navigated(f.owner)]
]) {
  test(`${why} cleans up the stage on an already-seen start`, t => {
    const f = fixture(t, { seen: true })
    const stage = f.lay()
    close(f, stage)
    assert.equal(stage.destroyed, true)
    f.assertClosedWith(why)
    f.assertRestored()
    f.advance(40_000)
    assert.equal(f.owner.shows, 0)
    assert.equal(f.owner.hides, 0)
    f.assertClosedWith(why)
  })
}

for (const [why, reason, crash] of [
  ['owner-gone', 'page-failed', f => f.owner.webContents.emit('render-process-gone')],
  ['stage-gone', 'stage-closed', (_f, stage) => stage.webContents.emit('render-process-gone')]
]) {
  test(`a crash (${why}) during a held start closes the stage and releases the owner once`, t => {
    const f = fixture(t)
    const stage = f.lay()
    crash(f, stage)
    assert.equal(stage.destroyed, true)
    f.assertRestored()
    f.assertClosedWith(why)
    assert.deepEqual(f.releases(), [{ step: 'first-run', shown: reason }])
    f.advance(40_000)
    assert.equal(f.owner.shows, 1)
  })
}

test('a ready first-run card waits for its reader even past both startup timeouts', t => {
  const f = fixture(t, { hidden: true })
  assert.equal(f.run.claim(), true)
  const stage = f.lay()
  f.run.stage({kind:'start'})
  f.run.stage({kind:'ready'})
  f.advance(65_000)
  assert.deepEqual(f.releases(), [])
  assert.equal(stage.destroyed, false)
  stage.destroy()
  assert.deepEqual(f.releases(), [{step:'first-run',released:'stage-closed'}])
  f.assertRestored()
})

test('the stage expires at 30 seconds, not 29.9, and the timer is removed', t => {
  const f = fixture(t, { seen: true })
  const stage = f.lay()
  f.advance(29_900)
  assert.equal(stage.destroyed, false)
  assert.deepEqual(f.notes, [])
  f.advance(30_000)
  assert.equal(stage.destroyed, true)
  f.assertClosedWith('stage-timeout')
  f.assertRestored()
})

test('an unresponsive stage still releases its owner after reporting ready', t => {
  const f = fixture(t, { hidden: true })
  f.run.claim()
  const stage = f.lay()
  f.run.stage({kind:'start'})
  f.run.stage({kind:'ready'})
  stage.emit('unresponsive')
  assert.equal(stage.destroyed, true)
  f.assertClosedWith('stage-unresponsive')
  assert.equal(f.releases().length, 1)
  f.assertRestored()
})

test('a page closing its stage at five seconds leaves no timer or close note', t => {
  const f = fixture(t, { seen: true })
  const stage = f.lay()
  f.advance(5_000)
  stage.destroy()
  f.assertRestored()
  f.assertClosedWith()
  f.advance(30_000)
  assert.deepEqual(f.notes, [])
})

test('replaying the opening three times does not accumulate listeners or affect main-window visibility', t => {
  const f = fixture(t, { seen: true })
  for (let i = 0; i < 3; i++) {
    const stage = f.lay()
    stage.destroy()
    f.assertRestored()
  }
  assert.equal(f.owner.shows, 0)
  assert.equal(f.owner.hides, 0)
  f.assertClosedWith()
})

test('no page event: the attach ceiling shows the first-start window at 30 seconds', t => {
  const f = fixture(t)
  assert.equal(f.timers.size, 1)
  f.advance(29_900)
  assert.equal(f.owner.shows, 0)
  assert.deepEqual(f.notes, [])
  f.advance(30_000)
  assert.equal(f.owner.shows, 1)
  assert.deepEqual(f.releases(), [{ step: 'first-run', shown: 'ceiling' }])
  assert.equal(f.timers.size, 0)
  f.advance(40_000)
  assert.equal(f.owner.shows, 1)
})

test('a late load completion cannot delay the attach ceiling', t => {
  const f = fixture(t)
  f.advance(20_000)
  f.owner.webContents.emit('did-finish-load')
  assert.deepEqual([...f.timers.values()].map(timer => timer.at).sort(), [30_000, 35_000])
  f.advance(29_900)
  assert.equal(f.owner.shows, 0)
  f.advance(30_000)
  assert.equal(f.owner.shows, 1)
  assert.deepEqual(f.releases(), [{ step: 'first-run', shown: 'ceiling' }])
  assert.equal(f.timers.size, 0)
  f.advance(35_000)
  assert.equal(f.owner.shows, 1)
})

test('the early card releases at five seconds and cancels both hold timers', t => {
  const f = fixture(t)
  f.advance(1_000)
  assert.equal(f.run.claim(), true)
  assert.deepEqual([...f.timers.values()].map(timer => timer.at).sort(), [13_000, 30_000])
  f.advance(5_000)
  f.run.cardShown()
  assert.equal(f.owner.shows, 1)
  assert.deepEqual(f.releases(), [{ step: 'first-run', shown: 'card-shown' }])
  assert.equal(f.timers.size, 0)
  f.advance(30_000)
  assert.equal(f.owner.shows, 1)
})

test('owner close at three seconds cancels hold and stage without a close note', t => {
  const f = fixture(t)
  const before = f.listeners()[1]
  const stage = f.lay()
  f.owner.webContents.emit('did-finish-load')
  f.advance(3_000)
  f.owner.destroy()
  assert.equal(stage.destroyed, true)
  assert.equal(f.timers.size, 0)
  assert.deepEqual(f.listeners(), [{}, before])
  f.advance(40_000)
  assert.equal(f.owner.shows, 0)
  assert.deepEqual(f.notes, [])
})

test('an already-seen start has no hold ceiling', t => {
  const f = fixture(t, { seen: true })
  assert.equal(f.run.due, false)
  assert.equal(f.timers.size, 0)
  f.advance(30_000)
  assert.equal(f.owner.shows, 0)
  assert.deepEqual(f.notes, [])
})

for (const [reason, finish] of [
  ['ceiling', f => f.advance(30_000)],
  ['card-shown', f => { assert.equal(f.run.claim(), true); f.run.cardShown() }],
  ['stage-closed', f => { const stage = f.lay(); assert.equal(stage.stageShows, 0); stage.destroy() }],
  ['claim-false', f => { assert.equal(f.run.claim(), true); assert.equal(f.run.claim(), false) }],
  ['page-failed', f => f.owner.webContents.emit('render-process-gone')],
  ['load-timeout', f => { f.owner.webContents.emit('did-finish-load'); f.advance(15_000) }],
  ['claim-timeout', f => { assert.equal(f.run.claim(), true); f.advance(12_000) }]
]) {
  test(`hidden staged first start records exactly one release by ${reason}`, t => {
    const f = fixture(t, { hidden: true })
    assert.equal(f.run.due, true)
    assert.equal(f.run.show, false)
    finish(f)
    f.run.pageFailed()
    f.run.cardShown()
    f.run.claim()
    f.advance(40_000)
    assert.equal(f.owner.shows, 0)
    assert.equal(f.timers.size, 0)
    assert.deepEqual(f.releases(), [{ step: 'first-run', released: reason }])
  })
}
