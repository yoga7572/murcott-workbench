// A conversation the person cleared stays cleared, and what the CLI says outside of an answer is shown.
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { fixture } from './seat-fixtures/driver.mjs'

import { join } from 'node:path'
import { chatWorld } from './bots-fixtures/chat.mjs'
import { harness } from './session-fixtures/harness.mjs'
import { transcript } from './session-fixtures/transcript.mjs'

const samples = readFileSync(new URL('./seat-fixtures/hook-samples-real.jsonl', import.meta.url), 'utf8')
  .trim().split('\n').map(line => JSON.parse(line).event)
const shape = name => structuredClone(samples.find(e => e.hook_event_name === name))

test('a clear left unconfirmed is not reported as answered', async t => {
  const x = fixture(t, true, {settleMs:20, eventTimeoutMs:100})
  x.put('SessionStart', shape('SessionStart'))
  const attempts = []
  // The Core acknowledged delivery to the terminal, not a new session or an executed command.
  x.terminal.send = async (_h, text) => { attempts.push(text); return {turn:3, started:false} }
  x.enqueue('/clear')
  await x.tick()
  assert.deepEqual(attempts, ['/clear'])
  assert.equal(x.rows()[0].status, 'sent')
  x.elapse(21)
  await x.tick()
  assert.equal(x.seat().sessionId, SID)
  assert.notEqual(x.rows()[0].status, 'answered', 'an idle composer and a negative start ACK are not a clear receipt')
})

async function journal(t) {
  const h = harness(t), sid = shape('SessionStart').session_id, f = transcript(t, sid)
  const pid = shape('UserPromptSubmit').prompt_id
  f.start()
  h.j.close()
  h.options.clock = () => 9000
  h.open()
  async function hook(name, at, more) {
    h.x.put(name, {...shape(name), session_id:sid, transcript_path:f.path, cwd:f.root, ...more}, 'a', at)
    await h.x.tick()
    h.j.sync()
  }
  await hook('SessionStart', 1000)
  await hook('UserPromptSubmit', 2000, {prompt:'read the result'})
  f.user(2000, pid, 'read the result')
  const bodies = () => h.j.history({sessionId:'session-a', direction:'tail'}).page.items.map(i => i.body)
  return {h, f, pid, bodies}
}

test('a native warning between two messages reaches the bot journal', async t => {
  const {h, f, bodies} = await journal(t)
  const warning = 'Unknown command: /missing-example'
  f.put(f.base('system', 2100, {subtype:'informational', level:'warning', isMeta:false, content:warning}))
  f.say(2200, 'next message')
  h.j.sync()
  assert.ok(bodies().some(b => b.blocks?.some(k => k.text === 'next message')))
  assert.ok(JSON.stringify(bodies()).includes(warning), 'the warning was skipped even though the following record was read')
  f.put(f.base('system', 2300, {subtype:'informational', level:'notice', isMeta:false, content:'Usage limit reached'}))
  f.put(f.base('system', 2310, {subtype:'informational', level:'info', isMeta:false, content:'not for the person'}))
  f.put(f.base('system', 2320, {subtype:'informational', level:'warning', isSidechain:true, content:'of a helper'}))
  h.j.sync()
  assert.deepEqual(bodies().filter(b => b.kind === 'status').map(b => [b.tone, b.text]).slice(-2),
    [['warning', warning], ['neutral', 'Usage limit reached']])
})

const SID = shape('SessionStart').session_id, PID = shape('UserPromptSubmit').prompt_id
const startTime = 1_800_000_000_000
async function bot(t) {
  t.mock.timers.enable({apis:['Date'], now:startTime})
  const x = await chatWorld(t), entry = x.bots.create({name:'Fixture'})
  const {sessionId} = await x.chats.open({botId:entry.id})
  const seat = x.chats.seatOf(sessionId), f = transcript(t, SID), spool = join(x.dir, 'agent', 'spool')
  let serial = 0
  f.start()
  mkdirSync(spool, {recursive:true})
  const hook = async (name, fields = {}) => {
    const event = {...shape(name), session_id:SID, transcript_path:f.path, cwd:f.root, ...fields}
    if (name !== 'SessionStart') event.prompt_id = PID
    writeFileSync(join(spool, String(++serial).padStart(6, '0') + '.json'),
      JSON.stringify({seat, at:startTime, event}))
    await x.agents.seats.tick()
  }
  await hook('SessionStart')
  await hook('UserPromptSubmit', {prompt:'check the notes'})
  f.user(startTime, PID, 'check the notes')
  const stop = () => hook('Stop', {background_tasks:[], last_assistant_message:'Round finished.'})
  return {x, f, hook, stop, seat:() => x.agents.seats.seat(seat), mode:() => x.chats.permissionOf(sessionId)}
}

test('a mode change after a silent clear never resumes the pre-clear conversation', async t => {
  const b = await bot(t)
  await b.stop()
  const next = 'd043cd77-96d9-4dba-b99f-0c29d6d5b224'
  const fresh = transcript(t, next)
  fresh.start()
  // A second SessionStart with source=clear is modeled on the supported driver contract.
  await b.hook('SessionStart', {source:'clear', session_id:next, transcript_path:fresh.path})
  assert.equal(b.seat().sessionId, next)
  await b.mode().change('ask')
  assert.ok(b.x.started.slice(1).every(spec => !spec.argv.includes(SID)), 'the arguments resurrect the context the person cleared')
})
