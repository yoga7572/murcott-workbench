import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { fixture } from './seat-fixtures/driver.mjs'

const payload = (x) => x.s.events('a').at(-1).payload
const bytes = v => Buffer.byteLength(JSON.stringify(v))
async function start(t) {
  const x = fixture(t)
  x.put('SessionStart'); x.put('UserPromptSubmit',{prompt_id:'p',prompt:'q'}); await x.tick()
  return x
}

test('三種工具事實在提交後通知，不動席位快照、許可、出匣或送字', async t => {
  const x = await start(t)
  x.put('PermissionRequest',{prompt_id:'p'}); await x.tick()
  x.elapse(10)
  const seat = x.seat(), events = []
  x.d.subscribe(n => events.push([n,x.d.eventsAfter('a').at(-1).disposition]))
  const fields = {tool_name:'Read',tool_use_id:'t',prompt_id:'p',agent_id:'child',
    model:'do-not-update-seat',cwd:'/other',transcript_path:'/never/read',ignored:'absent',
    tool_input:{file_path:'x'},tool_response:{file:{content:'y'}},error:'err',duration_ms:0,is_interrupt:false}
  for (const name of ['PreToolUse','PostToolUse','PostToolUseFailure']) {
    x.put(name,fields); await x.tick()
    const e = payload(x); assert.equal(e.ignored,undefined)
    for (const [k,v] of Object.entries(fields).filter(([k]) => k !== 'ignored')) assert.deepEqual(e[k],v)
    assert.deepEqual(x.seat(),seat); assert.deepEqual(x.rows(),[]); assert.deepEqual(x.sent,[])
  }
  assert.deepEqual(events,[...['tool_start','tool_end','tool_failed']].map(d => [{type:'event',seatId:'a'},d]))
  x.put('PreToolUse',{...fields,session_id:'stale'}); await x.tick()
  assert.equal(x.s.events('a').at(-1).disposition,'inactive_session')
  assert.equal(events.length,3); assert.deepEqual(x.seat(),seat)
})

test('入 SQLite 前按 Unicode 碼點截字串與錯誤，省略號算一字，保留真正輸出的長度與指紋', async t => {
  const x = await start(t), text = '🍇'.repeat(262144), err = '𠮷'.repeat(4097)
  const db = new DatabaseSync(join(x.spool,'..','seat.db'),{readOnly:true}); t.after(() => db.close())
  x.put('PostToolUse',{tool_name:'Read',tool_input:{s:text},tool_response:{file:{content:text}}}); await x.tick()
  const row = db.prepare('SELECT payload FROM events ORDER BY id DESC LIMIT 1').get().payload
  assert.ok(Buffer.byteLength(row) < 20000); assert.ok(!row.includes(text))
  const e = JSON.parse(row)
  assert.equal(e.tool_input.s,'🍇'.repeat(1999)+'…'); assert.equal(e.tool_response.file.content,e.tool_input.s)
  assert.deepEqual(e._truncated,{tool_input:true,tool_response:true})
  assert.deepEqual(e._originalOutput,{byteLength:1048576,digest:createHash('sha256').update(text).digest('hex')})
  x.put('PostToolUseFailure',{error:err,tool_input:'😀'.repeat(2000)}); await x.tick()
  assert.equal(payload(x).error,'𠮷'.repeat(4095)+'…'); assert.deepEqual(payload(x)._truncated,{error:true})
  assert.equal(payload(x).tool_input,'😀'.repeat(2000))
  assert.equal(payload(x)._originalOutput.byteLength,Buffer.byteLength(err))
})

test('陣列最多二十項、容器最多六層；截斷標記不混入使用者資料', async t => {
  const x = await start(t), list = Array.from({length:21},(_,i) => i)
  x.put('PreToolUse',{tool_input:{list,a:{b:{c:{d:{e:{f:{g:1},keep:'value'}}}}}},tool_response:[false,null]})
  await x.tick()
  const e = payload(x)
  assert.deepEqual(e.tool_input.list,list.slice(0,20)); assert.deepEqual(e.tool_input.a.b.c.d.e,{f:null,keep:'value'})
  assert.deepEqual(e.tool_response,[false,null]); assert.deepEqual(e._truncated,{tool_input:true})
})

test('各預算獨立，依最長字串減半；單靠鍵、數字或控制字元也不能突破 16 KiB', async t => {
  const x = await start(t), many = Object.fromEntries(Array.from({length:7000},(_,i) => ['key'+i,i]))
  const long = '🐻'.repeat(2000)
  x.put('PostToolUse',{tool_input:[long,long,'z'.repeat(600)],tool_response:many}); await x.tick()
  const e = payload(x)
  assert.equal([...e.tool_input[0]].length,1000); assert.equal(e.tool_input[0].at(-1),'…')
  assert.equal(e.tool_input[1],long); assert.equal(e.tool_input[2].length,600)
  for (const k of ['tool_input','tool_response']) {
    assert.ok(bytes(e[k]) <= 16384); assert.equal(e._truncated[k],true)
  }
  assert.ok(Object.keys(e.tool_response).length < 7000)
  x.put('PostToolUse',{tool_input:JSON.parse('{"__proto__":"kept"}'),tool_response:Array(20).fill('\0'.repeat(2000))})
  await x.tick(); assert.equal(payload(x).tool_input.__proto__,'kept')
  assert.ok(bytes(payload(x).tool_response) <= 16384)
})

test('舊事件照原樣存，不對舊的許可輸入作工具截斷', async t => {
  const x = await start(t), input = {v:'x'.repeat(12000)}
  x.put('PermissionRequest',{tool_input:input,other:'keep',prompt_id:'p'}); await x.tick()
  assert.deepEqual(payload(x).tool_input,input); assert.equal(payload(x).other,'keep')
  assert.equal(payload(x)._truncated,undefined)
})
