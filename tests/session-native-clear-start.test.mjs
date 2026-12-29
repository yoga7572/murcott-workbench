import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createNativeChat } from '../core/session/native-chat.mjs'
import { fixture } from './seat-fixtures/driver.mjs'
import { transcript } from './session-fixtures/transcript.mjs'
import { until } from './patience.mjs'

const dividers = page => page.messages.filter(m => m.blocks.some(b => b.presentation === 'context-cleared'))
const words = page => page.messages.map(m => m.blocks[0].text)
async function open(t) {
  const x = fixture(t), old = transcript(t,'old'), next = transcript(t,'next')
  const bind = () => {
    const chat = createNativeChat({driver:x.d,every:10})
    t.after(() => chat.close())
    return chat
  }
  const hook = async (name,fields,seat = 'a') => { x.put(name,{session_id:'old',transcript_path:old.path,...fields},seat); await x.tick() }
  const end = (reason = 'clear') => hook('SessionEnd',{reason})
  const start = (source = 'clear',seat) => hook('SessionStart',{session_id:'next',transcript_path:next.path,source},seat)
  const ask = (fields = {}) => ({agent:'claude',sessionId:'next',...fields})
  await hook('SessionStart',{source:'startup'})
  old.user(1,'p','before'); old.say(2,'old answer')
  await hook('UserPromptSubmit',{prompt_id:'p',prompt:'before'})
  await hook('Stop',{prompt_id:'p',last_assistant_message:'old answer'})
  return {x,old,next,bind,chat:bind(),hook,end,start,ask}
}

test('專案只在新逐字稿開頭畫一條分界，重讀、訂閱、改檔和重啟後不多一條',async t => {
  const {x,old,next,bind,chat,end,start,ask} = await open(t), frames = []
  const before = readFileSync(old.path)
  await end(); next.start(); await start()
  const accepted = x.d.eventsAfter('a').slice(-2)
  assert.deepEqual(accepted.map(e => [e.sessionId,e.disposition,e.payload.reason ?? e.payload.source]),
    [['old','session_end','clear'],['next','session_start','clear']])
  const empty = chat.readSession(ask())
  assert.equal(dividers(empty).length,1)
  const row = empty.messages[0]
  assert.equal(row.role,'system'); assert.equal(row.blocks[0].type,'text')
  assert.ok(row.blocks[0].text.trim()); assert.equal(row.timestamp,accepted[1].at)
  assert.equal(empty.beforeOffset,0); assert.equal(empty.hasMore,false)
  const stop = chat.subscribe(ask(),e => frames.push(e))
  assert.deepEqual(frames[0].messages,[row])
  next.user(3,'q','after'); next.say(4,'new answer')
  await until(() => frames.some(f => words(f).includes('new answer')))
  assert.deepEqual(frames.flatMap(dividers),[row])
  const page = chat.readSession(ask())
  assert.deepEqual(words(page).slice(1),['after','new answer'])
  assert.deepEqual(page.messages[0],row); assert.ok(row.transcriptOrder < page.messages[1].transcriptOrder)
  assert.equal(page.beforeOffset,0); assert.throws(() => chat.readSession(ask({sessionId:'old'})),/No tab/)
  next.start(); await until(() => frames.at(-1).type === 'replacement')
  assert.deepEqual(frames.at(-1).messages,[row])
  stop(); chat.close(); x.restart()
  assert.deepEqual(bind().readSession(ask()).messages,[row])
  assert.deepEqual(readFileSync(old.path),before); assert.equal(next.size(),0)
  assert.equal(x.d.eventsAfter('a').length,5); assert.deepEqual(x.rows(),[])
})

test('分頁時分界跟著第一行，不出現在截短的新頁或空白的上一頁',async t => {
  const {next,chat,end,start,ask} = await open(t)
  await end(); await start(); next.user(3,'q','after'); next.say(4,'answer')
  const last = chat.readSession(ask({limit:1}))
  assert.deepEqual(words(last),['answer']); assert.equal(last.hasMore,true)
  const first = chat.readSession(ask({beforeOffset:last.beforeOffset,limit:1}))
  assert.equal(first.hasMore,false); assert.equal(first.beforeOffset,0)
  assert.equal(dividers(first).length,1); assert.equal(words(first)[1],'after')
  assert.deepEqual(chat.readSession(ask({beforeOffset:0})).messages,[])
})

test('新檔尚未建立照常等待，檔案出現後才把分界隨快照傳出',async t => {
  const {next,chat,end,start,ask} = await open(t), frames = []
  await end(); await start()
  assert.equal(chat.readSession(ask()).notFound,true)
  const stop = chat.subscribe(ask(),e => frames.push(e))
  assert.deepEqual(frames,[{type:'snapshot',messages:[],hasMore:false,pending:true}])
  next.start(); await until(() => frames.length > 1)
  assert.equal(dividers(frames[1]).length,1); stop()
  next.raw('bad line\n'); assert.ok(chat.readSession(ask()).error)
})

test('打過 /clear 或 /clear later、切分頁、檔案清空、只有結束都不是清除證據',async t => {
  const {old,chat,end,hook,ask} = await open(t), request = ask({sessionId:'old'})
  for (const text of ['/clear later','/clear']) {
    old.user(3,'q',text); await hook('UserPromptSubmit',{prompt_id:'q',prompt:text})
    assert.equal(dividers(chat.readSession(request)).length,0)
  }
  old.start(); await end()
  const frames = []
  for (let i=0;i<2;i++) chat.subscribe(request,e => frames.push(e))()
  assert.deepEqual(frames.flatMap(f => f.messages),[])
})

for (const [reason,source] of [[null,'startup'],['resume','resume'],
  ['clear','resume'],['clear','startup'],['clear','compact']]) {
  test('開始事件沒有明示清空就不畫分界 '+String(reason)+' → '+source,async t => {
    const {next,chat,end,start,ask} = await open(t)
    if (reason) await end(reason)
    await start(source); next.user(1,'q','next')
    assert.deepEqual(words(chat.readSession(ask())),['next'])
  })
}

test('無對話的新席位、重複或失效回報均不新增分界',async t => {
  const {x,next,chat,hook,end,start,ask} = await open(t)
  next.start(); await end()
  x.add('b'); await start('clear','b')
  assert.deepEqual(chat.readSession(ask()).messages,[])
  await hook('SessionStart',{source:'clear'})
  assert.equal(x.d.eventsAfter('a').at(-1).disposition,'duplicate_session')
  assert.equal(dividers(chat.readSession(ask({sessionId:'old'}))).length,0)
  await hook('SessionEnd',{reason:'clear',session_id:'stale'})
  assert.equal(x.d.eventsAfter('a').at(-1).disposition,'inactive_session')
  assert.equal(dividers(chat.readSession(ask({sessionId:'old'}))).length,0)
})

test('清除後手動切回原會話再回來，不沿用舊的清除記號',async t => {
  const {old,next,chat,hook,end,start,ask} = await open(t)
  await end(); next.start(); await start()
  assert.equal(dividers(chat.readSession(ask())).length,1)
  await hook('SessionEnd',{session_id:'next',transcript_path:next.path,reason:'resume'})
  await hook('SessionStart',{source:'resume'})
  assert.deepEqual(words(chat.readSession(ask({sessionId:'old'}))),['before','old answer'])
  await end('resume'); await start('resume')
  assert.deepEqual(chat.readSession(ask()).messages,[])
  assert.ok(old.size()>0)
})

test('結束回報遺失或遲到，受理的新會話開始已經明示清空，只留一行',async t => {
  const {x,next,chat,end,start,ask} = await open(t)
  next.start(); await start()
  const first = chat.readSession(ask())
  assert.equal(dividers(first).length,1)
  await end()
  assert.equal(x.d.eventsAfter('a').at(-1).disposition,'inactive_session')
  await start()
  assert.equal(x.d.eventsAfter('a').at(-1).disposition,'duplicate_session')
  assert.deepEqual(chat.readSession(ask()).messages,first.messages)
})

test('席位報告的當前路徑與清空時不符，不能把分界帶到同名檔',async t => {
  const {next,chat,hook,start,ask} = await open(t)
  const other = transcript(t,'next')
  next.start(); await start()
  assert.equal(dividers(chat.readSession(ask())).length,1)
  other.user(6,'q','different file')
  await hook('UserPromptSubmit',{session_id:'next',transcript_path:other.path,prompt_id:'q',prompt:'different file'})
  assert.deepEqual(words(chat.readSession(ask({transcriptPath:next.path}))),['different file'])
})

test('連續兩次清空，中間沒有新回合，不在空對話再畫一條',async t => {
  const {next,chat,hook,start,ask} = await open(t)
  next.start(); await start()
  assert.equal(dividers(chat.readSession(ask())).length,1)
  const last = transcript(t,'last'); last.start()
  await hook('SessionStart',{session_id:'last',transcript_path:last.path,source:'clear'})
  assert.deepEqual(chat.readSession(ask({sessionId:'last'})).messages,[])
})

test('清空後重啟新席位並 resume 同一檔案，不能借用舊席位的分界',async t => {
  const {x,next,chat,start,ask} = await open(t)
  next.start(); await start()
  assert.equal(dividers(chat.readSession(ask())).length,1)
  chat.close(); x.restart(); x.add('b')
  await start('resume','b')
  assert.equal(x.d.eventsAfter('b')[0].disposition,'session_start')
  const resumed = createNativeChat({driver:{
    seats:() => [x.seat('b')],eventsAfter:(...args) => x.d.eventsAfter(...args)}})
  t.after(() => resumed.close())
  assert.deepEqual(resumed.readSession(ask()).messages,[])
})

test('恰好 300 行與多頁，分界只和首行一起出現；beforeOffset 仍以實際位元組計',async t => {
  const {next,chat,start,ask} = await open(t)
  next.note('mode'); await start()
  const firstByte = next.size()
  const put = (from,to) => { for (let n=from;n<=to;n++) next.say(n,'row '+n) }
  put(1,300)
  const exact = chat.readSession(ask({limit:300}))
  assert.equal(exact.messages.length,301)
  assert.equal(exact.beforeOffset,firstByte); assert.equal(exact.hasMore,false)
  const [boundary,first] = exact.messages
  assert.deepEqual(dividers(exact),[boundary]); assert.equal(boundary.transcriptOrder,-1)
  assert.equal(boundary.transcriptOffset,firstByte); assert.equal(first.transcriptOffset,firstByte)
  assert.equal(first.transcriptOrder,firstByte)
  assert.deepEqual(chat.readSession(ask({beforeOffset:firstByte})).messages,[])
  put(301,901)
  let page = chat.readSession(ask({limit:300})), all = page.messages.slice(), pages=1
  while (page.hasMore) {
    assert.equal(dividers(page).length,0)
    const beforeOffset = page.beforeOffset
    page = chat.readSession(ask({limit:200,beforeOffset}))
    assert.ok(page.beforeOffset < beforeOffset); pages++
    all = page.messages.concat(all)
  }
  assert.equal(pages,5); assert.equal(page.beforeOffset,firstByte)
  assert.deepEqual(dividers(page),[boundary])
  assert.deepEqual(words({messages:all.slice(1)}),Array.from({length:901},(_,i) => 'row '+(i+1)))
  assert.deepEqual(chat.readSession(ask({beforeOffset:0})).messages,[])
})
