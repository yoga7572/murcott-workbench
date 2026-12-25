import test from 'node:test'
import assert from 'node:assert/strict'
import { replacementWorld } from './pane-fixtures/replacement.mjs'

test('opening the chat from the page replaces the styled tab at its exact group position', async t => {
  const w = await replacementWorld(t), {x, where, bot, old, sessionId} = w
  const { tab: side } = await x.book.createTerminal(where)
  const { tab: tail } = await x.book.createTerminal(where)
  const first = x.book.list(where).activeGroupId
  x.book.move({ ...where, tabId: side.id, targetGroupId: first, kind: 'split', splitDirection: 'right' })
  const target = x.book.list(where).activeGroupId
  x.book.move({ ...where, tabId: old, targetGroupId: target, kind: 'move-to-group', index: 1 })
  x.book.move({ ...where, tabId: tail.id, targetGroupId: target, kind: 'move-to-group', index: 2 })
  x.book.activate({ ...where, tabId: old })
  const before = x.book.list(where)
  const original = w.tabs().find(p => p.parentTabId === old)
  x.live.delete(x.book.lookup(original.terminal).handle); await x.agents.seats.tick()
  assert.deepEqual(await x.chats.open({botId: bot.id}), {sessionId})
  const next = w.verify(), after = x.book.list(where)
  assert.deepEqual(after.tabGroups, before.tabGroups.map(g => ({ ...g, activeTabId: g.activeTabId === old ? next : g.activeTabId,
    tabOrder: g.tabOrder.map(id => id === old ? next : id) })))
  assert.deepEqual(after.tabGroupLayout, before.tabGroupLayout)
  assert.deepEqual(after.retiredTerminalSurfaces.map(p => p.terminal), [original.terminal])
  assert.ok(w.tabs().find(p => p.parentTabId === next).isActive)
})

test('a program keeps its own tab and looks; its successor gets the default looks beside it', async t => {
  const w = await replacementWorld(t), {x, where, old, sessionId} = w
  const [handle, spec] = [...x.live][0]
  await w.end(); x.live.set(handle, spec)
  x.facts.set(handle, {pid: 10, argv: ['/bin/sh'], foreground: { pid: 11, argv: ['editor'] }})
  assert.deepEqual(await x.chats.chatOf(sessionId).reopen(), {kept: true})
  const next = x.chats.seatOf(sessionId), [a, b] = w.tabs()
  assert.deepEqual([a.parentTabId,b.parentTabId], [old,next])
  for (const [k,v] of Object.entries(w.props)) assert.equal(a[k], v)
  assert.deepEqual([b.title,b.color,b.isPinned,b.viewMode], ['Member',undefined,undefined,undefined])
  assert.deepEqual(x.book.list(where).tabGroups[0].tabOrder.slice(-2), [old,next]); assert.ok(x.live.has(handle))
})

test('changing the permission mode while idle goes through the same styled replacement', async t => {
  const w = await replacementWorld(t)
  await w.hook('SessionStart')
  await w.x.chats.permissionOf(w.sessionId).change('ask')
  const next = w.verify()
  assert.deepEqual(w.x.renewed, [{sessionId: w.sessionId, seatId: next, mode: 'ask'}])
  assert.equal(w.x.live.size, 1); assert.equal(w.x.started.length, 2)
})

test('the take-again button restarts the ended CLI without sending a message', async t => {
  const w = await replacementWorld(t)
  await w.hook('SessionStart'); await w.hook('UserPromptSubmit', {prompt_id:'first',prompt:'hello'})
  await w.hook('StopFailure', {prompt_id:'first',error:'server_error'})
  await w.hook('SessionEnd', {reason:'other'})
  const row = w.page().items.find(p => p.body.seatStop?.held); assert.ok(row)
  assert.deepEqual(await w.takeAgain(row.itemId), {ok:true})
  const next = w.verify()
  assert.deepEqual(w.x.agents.seats.outbox(next), []); assert.deepEqual(w.x.typed, [])
})

test('sending one message after the CLI ends moves the chat to one styled terminal', async t => {
  const w = await replacementWorld(t)
  await w.end(); await w.say(); w.verify()
  assert.equal(w.tabs().length, 1); assert.equal(w.x.live.size, 1)
})

test('after a backend restart the shell keeps its style, then one message replaces it with one styled CLI', async t => {
  const w = await replacementWorld(t), {x, old} = w, before = w.tabs()[0]
  await w.restart()
  const [shell] = w.tabs()
  assert.equal(shell.parentTabId, old); assert.equal(shell.launchAgent, undefined)
  assert.equal(shell.customTitle, before.customTitle); assert.equal(shell.color, before.color)
  assert.equal(x.chats.chatOf(w.sessionId).live(), false)
  await w.say(); w.verify(); assert.equal(w.tabs().length, 1); assert.equal(x.live.size, 1)
  assert.deepEqual(x.book.list(w.where).retiredTerminalSurfaces.map(p => p.terminal), [before.terminal, shell.terminal])
})

test('an exit report during a mode change waits and cannot take the old slot away', async t => {
  const w = await replacementWorld(t), { x, where, sessionId, old } = w
  await w.hook('SessionStart')
  const [{terminal}] = w.tabs()
  let arrived, complete
  const entered = new Promise(r => { arrived = r })
  x.held = { then(done) { complete = done; arrived() } }
  const change = x.chats.permissionOf(sessionId).change('ask')
  await entered
  assert.equal(x.live.size, 0, 'the old CLI is stopped before the new CLI starts')
  const exited = x.book.settleEnded({ ...where, tabId: old, terminal })
  const another = x.chats.open({botId: w.bot.id})
  complete(); await change
  assert.deepEqual(await another, {sessionId})
  assert.equal((await exited).closed, true); w.verify()
  assert.equal(x.started.length, 2); assert.equal(x.live.size, 1)
})

test('changing the permission mode beside a split with a program ends the old CLI and keeps that program', async t => {
  const w = await replacementWorld(t), { x, where, old, sessionId } = w
  await w.hook('SessionStart')
  const [cli] = [...x.live.keys()]
  await x.book.split({ terminal: w.tabs()[0].terminal, direction: 'horizontal' })
  const [other] = [...x.live.keys()].filter(handle => handle !== cli)
  x.facts.set(other, { pid: 20, argv: ['/bin/sh'], foreground: { pid: 21, argv: ['editor'] } })
  await x.chats.permissionOf(sessionId).change('ask')
  const next = x.chats.seatOf(sessionId)
  assert.notEqual(next, old)
  assert.ok(!x.live.has(cli), 'two CLIs never hold one conversation')
  assert.ok(x.live.has(other), 'the program of the person goes on')
  assert.ok(w.tabs().some(tab => tab.parentTabId === old))
  assert.equal(x.started.length, 3, 'the first CLI, the split, the second CLI')
})

test('the first snapshot that shows the successor already has its looks', async t => {
  const w = await replacementWorld(t), { x, where, old, props } = w, seen = []
  await w.hook('SessionStart')
  const stop = x.book.subscribe(where, () => seen.push(w.tabs().find(tab => tab.parentTabId !== old)))
  await x.chats.permissionOf(w.sessionId).change('ask'); stop?.()
  const first = seen.find(Boolean); assert.ok(first)
  for (const key of ['color', 'isPinned', 'viewMode']) assert.equal(first[key], props[key], key)
})
