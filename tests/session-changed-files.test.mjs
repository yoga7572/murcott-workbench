// What the chat's list of changed files is made from: the edits of a turn that landed, as the CLI's own
// conversation file tells them. The list itself is drawn by the page (native-chat-changed-files.spec.tsx).
import test from 'node:test'
import assert from 'node:assert/strict'
import { journalSchemas } from '../core/session/lib/session-lib.generated.mjs'
import { samples } from './seat-fixtures/driver.mjs'
import { harness } from './session-fixtures/harness.mjs'
import { transcript } from './session-fixtures/transcript.mjs'

const CLI = samples[0].session_id
const hunk = (...lines) => ({oldStart:1,oldLines:1,newStart:1,newLines:1,lines})
async function setup(t) {
  const h = harness(t), f = transcript(t,CLI), time = {now:1000}
  h.j.close(); h.options.clock = () => time.now; h.open()
  const hook = async (name,at,fields = {}) => { h.x.put(name,{transcript_path:f.path,prompt_id:'p',...fields},'a',at); time.now = Math.max(time.now,at); await h.x.tick(); h.j.sync() }
  const rows = () => h.j.history({sessionId:'session-a',direction:'tail'}).page.items
  const steps = () => rows().filter(r => r.body.kind === 'tool-call')
  f.start(); await hook('SessionStart',1000,{source:'startup'})
  await hook('UserPromptSubmit',2000,{prompt:'go'}); f.user(1990,'p','go')
  const start = async (at,id,name,input) => { f.call(at-1,id,name,input); await hook('PreToolUse',at,{tool_use_id:id,tool_name:name,tool_input:input}) }
  const step = async (at,id,name,input,result) => {
    await start(at,id,name,input)
    f.result(at+1,'p',id,'done',result)
    await hook('PostToolUse',at+2,{tool_use_id:id,tool_name:name,tool_response:result})
  }
  return {h,f,time,hook,rows,steps,start,step}
}

test('改檔的那一步帶著改了什麼：編輯是前後各行，新檔標成新增；重開主機後一樣',async t => {
  const {h,hook,steps,step} = await setup(t)
  await step(2100,'c1','Edit',{file_path:'/w/a',old_string:'1',new_string:'2'},{filePath:'/w/a',structuredPatch:[hunk('-1','+2')]})
  await step(2200,'c2','Write',{file_path:'/w/new',content:'x\ny\n'},{type:'create',filePath:'/w/new',content:'x\ny\n',structuredPatch:[]})
  await step(2300,'c3','Write',{file_path:'/w/old',content:'n\n'},{type:'update',filePath:'/w/old',content:'n\n',structuredPatch:[hunk('-o','+n')]})
  await step(2400,'c4','Bash',{command:'ls'},{stdout:'a',stderr:''})
  await hook('Stop',2500,{last_assistant_message:''})
  const patches = () => steps().map(r => r.body.editPatch), before = steps()
  assert.deepEqual(patches(),[
    {filePath:'/w/a',hunks:[hunk('-1','+2')]},
    {filePath:'/w/new',created:true,hunks:[{oldStart:0,oldLines:0,newStart:1,newLines:2,lines:['+x','+y']}]},
    {filePath:'/w/old',hunks:[hunk('-o','+n')]},undefined])
  for (const r of before) { assert.equal(r.body.state,'completed'); assert.deepEqual(journalSchemas.AgentJournalRenderItemSchema.parse(r),r) }
  h.j.close(); h.open(); assert.deepEqual(steps(),before)
})

test('被拒絕的編輯不算改過；檔裡寫著成功、只是沒收到結束通知的算',async t => {
  const {f,hook,steps,start} = await setup(t)
  await start(2100,'no','Edit',{file_path:'/w/a',old_string:'1',new_string:'2'})
  f.result(2101,'p','no',"The user doesn't want to proceed with this tool use.",'User rejected tool use',true)
  await start(2200,'yes','Edit',{file_path:'/w/b',old_string:'1',new_string:'2'})
  f.result(2201,'p','yes','updated',{filePath:'/w/b',structuredPatch:[hunk('-1','+2')]})
  await hook('Stop',2300,{last_assistant_message:''})
  assert.deepEqual(steps().map(r => [r.body.callId,r.body.state,!!r.body.editPatch]),[['no','failed',false],['yes','completed',true]])
})

test('很大的檔只帶開頭並標明不完整，整筆另外拿得到',async t => {
  const {h,hook,steps,step} = await setup(t), content = Array.from({length:6000},(_,i) => 'line '+i).join('\n')
  await step(2100,'c','Write',{file_path:'/w/big',content},{type:'create',filePath:'/w/big',content,structuredPatch:[]})
  await hook('Stop',2300,{last_assistant_message:''})
  const [row] = steps(), {hunks,truncated} = row.body.editPatch
  assert.equal(truncated,true); assert.equal(row.shortened,true)
  assert.ok(hunks[0].lines.length < 6000); assert.ok(Buffer.byteLength(JSON.stringify(row.body.editPatch)) < 17*1024)
  const {item} = h.j.item({sessionId:'session-a',itemId:row.itemId})
  assert.equal(item.body.editPatch.hunks[0].lines.length,6000); assert.equal(item.body.editPatch.truncated,undefined)
})

test('整檔改寫：舊的和新的各留開頭，增減寫真實總數；整筆拿得到全部',async t => {
  const {h,hook,steps,step} = await setup(t)
  const many = (sign,n,text) => Array.from({length:n},(_,i) => sign+text+i)
  const rewrite = (n,text) => ({oldStart:1,oldLines:n,newStart:1,newLines:n,lines:[...many('-',n,'old '+text),...many('+',n,'new '+text)]})
  const wide = 'x'.repeat(100)
  await step(2100,'c1','Write',{file_path:'/w/a',content:'a'},{type:'update',filePath:'/w/a',content:'a',structuredPatch:[rewrite(500,'')]})
  await step(2200,'c2','Write',{file_path:'/w/b',content:'b'},{type:'update',filePath:'/w/b',content:'b',structuredPatch:[rewrite(300,wide)]})
  await step(2300,'c3','Write',{file_path:'/w/c',content:'c'},{type:'update',filePath:'/w/c',content:'c',
    structuredPatch:[{...rewrite(900,wide),newLines:3,lines:[...many('-',900,wide),...many('+',3,'new ')]}]})
  await hook('Stop',2400,{last_assistant_message:''})
  const lines = patch => patch.hunks.flatMap(x => x.lines), of = (patch,sign) => lines(patch).filter(l => l[0] === sign)
  const [a,b,c] = steps(), whole = row => h.j.item({sessionId:'session-a',itemId:row.itemId}).item
  for (const [row,n] of [[a,500],[b,300]]) {
    const patch = row.body.editPatch
    if (row === b) {
      assert.equal(patch.truncated,true); assert.equal(row.shortened,true)
      assert.deepEqual([patch.added,patch.removed],[n,n])
      assert.ok(Buffer.byteLength(JSON.stringify(patch)) < 17*1024)
    }
    assert.ok(of(patch,'-').length > 50); assert.ok(of(patch,'+').length > 50)
    assert.ok(of(patch,'-')[0].endsWith('0')); assert.ok(of(patch,'+')[0].endsWith('0'))
    // What was kept of the new lines stands where it is in the file.
    assert.equal(patch.hunks.find(x => x.lines.some(l => l[0] === '+')).newStart,1)
    assert.deepEqual(journalSchemas.AgentJournalRenderItemSchema.parse(row),row)
    const full = whole(row)
    assert.equal(of(full.body.editPatch,'-').length,n); assert.equal(of(full.body.editPatch,'+').length,n)
    assert.equal(full.body.editPatch.truncated,undefined); assert.equal(full.shortened,undefined)
  }
  // The side that needs little is there in full.
  assert.equal(of(c.body.editPatch,'+').length,3); assert.deepEqual([c.body.editPatch.added,c.body.editPatch.removed],[3,900])
})

// A step first noted from an event that left part of it out, then filled in from the CLI's file.
for (const [why,late] of [['結果先寫進檔裡',false],['結束的通知先到，檔案後到',true]]) {
  test('工具輸入先記成有省略、之後從檔裡補齊：這一列不再帶省略的標記（'+why+'）',async t => {
    const {h,f,hook,steps,start,time} = await setup(t), command = 'echo '+'x'.repeat(6000), response = {stdout:'ok',stderr:''}
    if (late) {
      // Both events are taken after the wait for the file is over; then the file tells the whole of it.
      const about = {tool_use_id:'c',tool_name:'Bash',tool_input:{command}}
      h.x.put('PreToolUse',{transcript_path:f.path,prompt_id:'p',...about},'a',2100)
      h.x.put('PostToolUse',{transcript_path:f.path,prompt_id:'p',...about,tool_response:response},'a',2102)
      time.now = 9000; await h.x.tick(); h.j.sync()
      assert.equal(steps()[0].shortened,true)
      f.call(2099,'c','Bash',{command}); f.result(2101,'p','c','ok',response)
    } else {
      await start(2100,'c','Bash',{command})
      assert.equal(steps()[0].shortened,true)
      f.result(2101,'p','c','ok',response)
    }
    h.j.sync()
    const [row] = steps()
    assert.equal(row.body.input.command,command); assert.equal(row.body.output.head,'ok')
    assert.equal(Object.hasOwn(row,'shortened'),false)
    assert.deepEqual(journalSchemas.AgentJournalRenderItemSchema.parse(row),row)
    await hook('Stop',9500,{last_assistant_message:''})
    const before = steps(); h.j.close(); h.open(); assert.deepEqual(steps(),before)
  })
}

test('輸入大到只留得下開頭時，結果很短也不能當成補齊了；整筆另外拿得到',async t => {
  const {h,f,steps,start} = await setup(t), command = 'echo '+'x'.repeat(40000)
  await start(2100,'c','Bash',{command})
  f.result(2101,'p','c','ok',{stdout:'ok',stderr:''}); h.j.sync()
  const [row] = steps()
  assert.equal(row.body.output.head,'ok'); assert.notEqual(row.body.input.command,command); assert.equal(row.shortened,true)
  const {item} = h.j.item({sessionId:'session-a',itemId:row.itemId})
  assert.equal(item.body.input.command,command); assert.equal(item.shortened,undefined)
})

// Lines short enough for all of the edit to fit in the row, and lines too long for that.
for (const [why,text,part] of [['每行很短，整份放得下','L',false],['每行較長，只放得下一部分','line number ',true]]) {
  test('Write 整檔改寫 500 行（'+why+'）：回合照常結束，那一步是 500 增 500 減，重開主機後一樣',async t => {
    const {h,f,hook,rows,steps} = await setup(t), lines = sign => Array.from({length:500},(_,i) => sign+text+(i+1))
    const content = lines('n').join('\n')+'\n', input = {file_path:'/w/big.txt',content}
    const response = {type:'update',filePath:'/w/big.txt',content,originalFile:lines('o').join('\n')+'\n',
      structuredPatch:[{oldStart:1,oldLines:500,newStart:1,newLines:500,lines:[...lines('-o'),...lines('+n')]}]}
    const about = {tool_use_id:'c',tool_name:'Write',tool_input:input}
    f.call(2099,'c','Write',input); await hook('PreToolUse',2100,about)
    f.result(2101,'p','c','updated',response); await hook('PostToolUse',2102,{...about,tool_response:response})
    f.say(2200,'done'); await hook('Stop',2201,{last_assistant_message:'done'})
    const [row] = steps(), turn = rows().find(r => r.body.kind === 'turn'), patch = row.body.editPatch
    assert.equal(turn.body.state,'completed'); assert.equal(row.body.state,'completed')
    if (part) assert.deepEqual([patch.added,patch.removed,patch.truncated,row.shortened],[500,500,true,true])
    else {
      assert.equal(patch.truncated,undefined)
      for (const sign of ['+','-']) assert.equal(patch.hunks.flatMap(x => x.lines).filter(l => l[0] === sign).length,500)
    }
    const before = steps(); h.j.close(); h.open(); assert.deepEqual(steps(),before)
    assert.equal(h.j.item({sessionId:'session-a',itemId:row.itemId}).item.body.editPatch.hunks[0].lines.length,1000)
  })
}
