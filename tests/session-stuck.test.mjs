// A conversation that cannot be written down: it says so itself, and nothing else goes with it.
import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { samples } from './seat-fixtures/driver.mjs'
import { harness } from './session-fixtures/harness.mjs'
import { transcript } from './session-fixtures/transcript.mjs'
import { journalSchemas } from '../core/session/lib/session-lib.generated.mjs'

const CLI = samples[0].session_id, NOTE = '這段對話的紀錄有一部分讀不進來，終端裡的內容不受影響。'
// Session a has the CLI's file and one row nobody can store; session b is an ordinary one beside it.
async function setup(t) {
  const logged = []
  t.mock.method(console,'error',text => logged.push(text))
  const h = harness(t), f = transcript(t,CLI), time = {now:1000}
  h.x.add('b'); h.j.close(); h.options.clock = () => time.now; h.open()
  const other = fn => { const db = new DatabaseSync(h.db); try { return fn(db) } finally { db.close() } }
  const poison = () => other(db => db.exec(`CREATE TRIGGER bad BEFORE INSERT ON entries WHEN NEW.value LIKE '%poison%'
    BEGIN SELECT RAISE(ABORT,'this row cannot be stored'); END`))
  const cure = () => other(db => db.exec('DROP TRIGGER bad'))
  const hook = async (name,at,fields = {},seat = 'a') => {
    h.x.put(name,{...(seat === 'a' ? {transcript_path:f.path} : {}),...fields},seat,at); time.now = Math.max(time.now,at); await h.x.tick(); h.j.sync()
  }
  const page = id => h.j.history({sessionId:id,direction:'tail'}).page
  const texts = id => page(id).items.flatMap(r => r.body.kind === 'message' ? r.body.blocks.map(b => b.text) : r.body.kind === 'status' ? [r.body.text] : [])
  const kept = () => other(db => ({offset:db.prepare("SELECT last FROM offsets WHERE seat='a'").get()?.last,
    file:JSON.parse(db.prepare("SELECT data FROM sessions WHERE id='session-a'").get().data).file,
    turns:db.prepare('SELECT count(*) AS n FROM native_turn WHERE seat=\'a\'').get().n}))
  f.start()
  return {h,f,time,logged,poison,cure,hook,page,texts,kept}
}

test('兩段對話壞了一段：主機照樣起來，好的那段讀得到，壞的那段說出來，記錄檔只記一次',async t => {
  const {h,f,time,logged,poison,cure,hook,page,texts,kept} = await setup(t)
  await hook('SessionStart',1000,{source:'startup'}); await hook('SessionStart',1000,{source:'startup'},'b')
  await hook('UserPromptSubmit',2000,{prompt_id:'p',prompt:'first'}); f.user(1990,'p','first')
  f.say(2010,'before'); time.now = 2011; h.j.sync()
  assert.deepEqual(texts('session-a'),['first','before'])
  const place = kept()
  // The host was away while the CLI went on.
  h.j.close(); poison()
  f.say(2100,'fine'); f.say(2101,'poison'); f.say(2102,'after')
  h.x.put('Stop',{transcript_path:f.path,prompt_id:'p',last_assistant_message:'after'},'a',2103)
  h.x.put('UserPromptSubmit',{prompt_id:'q',prompt:'hello b'},'b',2104)
  h.x.put('Stop',{prompt_id:'q',last_assistant_message:'answer b'},'b',2105)
  time.now = 9000; await h.x.tick()
  h.open()
  assert.deepEqual(texts('session-b'),['hello b','answer b'])
  assert.deepEqual(texts('session-a'),['first','before',NOTE],'nothing of the failed look stays behind')
  assert.deepEqual(kept(),place)
  const note = page('session-a').items.at(-1)
  assert.deepEqual(note.body.seatStop,{kind:'unreadable'})
  assert.deepEqual(journalSchemas.AgentJournalRenderItemSchema.parse(note),note)
  assert.equal(logged.length,1); assert.match(logged[0],/session-a.*this row cannot be stored/)
  // Tried again and failed again: no new line in the log, no second row; the other one goes on meanwhile.
  for (let i = 0; i < 5; i++) { time.now += 60_000; h.j.sync() }
  await hook('UserPromptSubmit',time.now,{prompt_id:'r',prompt:'more b'},'b')
  assert.equal(logged.length,1); assert.deepEqual(texts('session-a'),['first','before',NOTE])
  assert.equal(texts('session-b').at(-1),'more b')
  // Once it can be stored the next look begins at the same place, and takes every line once.
  cure(); time.now += 60_000; h.j.sync()
  assert.deepEqual(texts('session-a'),['first','before','fine','poison','after'])
  assert.equal(page('session-a').items.find(r => r.body.kind === 'turn').body.state,'completed')
  assert.equal(logged.length,1)
})

test('一段從來沒寫進去過的對話，一開始就壞：打得開，看得到那一句',async t => {
  const {h,time,logged,poison,cure,hook,page,texts} = await setup(t)
  h.j.close(); poison()
  h.x.put('SessionStart',{source:'startup'},'a',1000); h.x.put('UserPromptSubmit',{prompt_id:'p',prompt:'poison'},'a',2000)
  time.now = 9000; await h.x.tick()
  // The very first look has to fail for this: there is no earlier state of the conversation.
  const db = new DatabaseSync(h.db); for (const name of ['sessions','offsets','changes','entries']) db.exec('DELETE FROM '+name); db.close()
  h.open()
  assert.deepEqual(texts('session-a'),[NOTE]); assert.equal(page('session-a').working,false); assert.ok(page('session-a').fence > 0)
  assert.equal(logged.length,1)
  cure(); time.now += 60_000; h.j.sync()
  assert.deepEqual(texts('session-a'),['poison'])
  await hook('Stop',time.now,{prompt_id:'p',last_assistant_message:'ok'})
  time.now += 5000; h.j.sync(); assert.deepEqual(texts('session-a'),['poison','ok'])
})

test('壞的那段不會一直重試：歇一會兒才再看一次',async t => {
  const {h,time,poison,hook} = await setup(t)
  await hook('SessionStart',1000,{source:'startup'}); poison()
  let looks = 0
  const real = h.x.d.eventsAfter
  h.x.d.eventsAfter = (seat,...rest) => { if (seat === 'a') looks++; return real(seat,...rest) }
  h.x.put('UserPromptSubmit',{prompt_id:'p',prompt:'poison'},'a',2000); time.now = 2000; await h.x.tick(); h.j.sync()
  assert.ok(looks > 0)
  const first = looks
  for (let i = 0; i < 10; i++) { time.now += 300; h.j.sync() }
  assert.equal(looks,first)
  time.now += 3000; h.j.sync(); assert.ok(looks > first)
})

test('退回之後重來，已經預讀過的那幾行不會漏掉',async t => {
  const {h,f,time,poison,cure,hook,texts} = await setup(t)
  await hook('SessionStart',1000,{source:'startup'})
  await hook('UserPromptSubmit',2000,{prompt_id:'p',prompt:'first'}); f.user(1990,'p','first')
  poison(); f.say(2100,'fine')
  // The line is taken with the first of these events, and undone with the second.
  h.x.put('Notification',{transcript_path:f.path,prompt_id:'p',notification_type:'idle_prompt'},'a',2101)
  h.x.put('UserPromptSubmit',{transcript_path:f.path,prompt_id:'q',prompt:'poison'},'a',2102)
  time.now = 9000; await h.x.tick(); h.j.sync()
  assert.deepEqual(texts('session-a'),['first',NOTE])
  cure(); time.now += 60_000; h.j.sync()
  assert.deepEqual(texts('session-a'),['first','fine','poison'])
})
