import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync,mkdirSync,readFileSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { journalSchemas } from '../core/session/lib/session-lib.generated.mjs'
import { linesBack,linesFrom,isTranscript } from '../core/session/transcript.mjs'
import { samples } from './seat-fixtures/driver.mjs'
import { harness } from './session-fixtures/harness.mjs'
import { transcript } from './session-fixtures/transcript.mjs'

const CLI = samples[0].session_id
// `now` is the clock of the chat: a row may wait for the other witness only while little time has passed.
async function setup(t) {
  const h = harness(t), f = transcript(t,CLI), time = {now:1000}
  h.j.close(); h.options.clock = () => time.now; h.open()
  const hook = async (name,at,fields = {}) => { h.x.put(name,{transcript_path:f.path,...fields},'a',at); time.now = Math.max(time.now,at); await h.x.tick(); h.j.sync() }
  const rows = () => h.j.history({sessionId:'session-a',direction:'tail'}).page.items
  const words = () => rows().map(r => r.body.kind === 'message' ? r.body.blocks.at(-1).text ?? r.body.blocks.at(-1).type : r.body.kind === 'tool-call' ? '#'+r.body.name : r.body.kind)
  f.start()
  await hook('SessionStart',1000,{source:'startup'})
  return {...h,h,f,time,hook,rows,words,sync:() => h.j.sync()}
}

test('話說在回合中間，聊天在回合結束前就有，而且站在它後面那一步的前面',async t => {
  const {f,time,hook,words,rows,sync} = await setup(t)
  await hook('UserPromptSubmit',2000,{prompt_id:'p',prompt:'go'})
  f.user(1990,'p','go')
  // The step is reported before the CLI has written down what it said before it.
  await hook('PreToolUse',2100,{prompt_id:'p',tool_use_id:'c1',tool_name:'Bash',tool_input:{command:'ls'}})
  assert.deepEqual(words(),['go','turn'])
  f.say(2050,'step one'); f.call(2060,'c1','Bash',{command:'ls'}); sync()
  assert.deepEqual(words(),['go','turn','step one','#Bash'])
  assert.equal(rows()[1].body.state,'running')
  await hook('PostToolUse',2200,{prompt_id:'p',tool_use_id:'c1',tool_name:'Bash',tool_response:{stdout:'a.txt'}})
  f.result(2201,'p','c1','a.txt',{stdout:'a.txt',stderr:''})
  // The last words are in the file: they are not said twice.
  f.say(2300,'done',{stop_reason:'end_turn'})
  await hook('Stop',2310,{prompt_id:'p',last_assistant_message:'done'})
  assert.deepEqual(words(),['go','turn','step one','#Bash','done'])
  assert.equal(rows()[1].body.state,'completed')
  for (const r of rows()) assert.ok(journalSchemas.AgentJournalRenderItemSchema.safeParse(r).success)
  time.now = 99_999; sync(); assert.equal(rows().length,5)
})

test('對話檔慢了或不說話，最多等兩秒；之後才寫到的同一句不重複',async t => {
  const {f,time,hook,words,sync} = await setup(t)
  await hook('UserPromptSubmit',2000,{prompt_id:'p',prompt:'go'})
  f.user(1990,'p','go')
  await hook('Stop',2300,{prompt_id:'p',last_assistant_message:'the end'})
  assert.deepEqual(words(),['go','turn'])
  time.now = 4299; sync(); assert.deepEqual(words(),['go','turn'])
  time.now = 4300; sync(); assert.deepEqual(words(),['go','turn','the end'])
  f.say(2290,'the end'); sync(); assert.deepEqual(words(),['go','turn','the end'])
})

test('檔不在、路徑不是這段對話的，照 hook 說的顯示，不等也不讀',async t => {
  const {f,hook,words} = await setup(t), other = transcript(t,'somebody-else')
  other.user(1500,'p','secret'); other.say(2100,'secret words')
  await hook('UserPromptSubmit',2000,{prompt_id:'p',prompt:'go',transcript_path:other.path})
  await hook('Stop',2300,{prompt_id:'p',last_assistant_message:'fine',transcript_path:other.path})
  assert.deepEqual(words(),['go','turn','fine'])
  assert.ok(isTranscript(f.path,CLI)); assert.ok(!isTranscript(other.path,CLI)); assert.ok(!isTranscript('/x/../'+CLI+'.jsonl',CLI))
})

test('步驟的輸入與輸出換成對話檔裡的全文；長的列上只放開頭，整筆另外拿得到',async t => {
  const {h,f,hook,rows,sync} = await setup(t), long = Array.from({length:6000},(_,i) => i+1).join('\n'), content = '字'.repeat(4000)
  await hook('UserPromptSubmit',2000,{prompt_id:'p',prompt:'go'})
  f.user(1990,'p','go')
  f.call(2050,'c1','Bash',{command:'seq 1 6000'}); f.call(2050,'c2','Write',{file_path:'/w/a',content})
  await hook('PreToolUse',2100,{prompt_id:'p',tool_use_id:'c1',tool_name:'Bash',tool_input:{command:'seq 1 6000'}})
  await hook('PreToolUse',2101,{prompt_id:'p',tool_use_id:'c2',tool_name:'Write',tool_input:{file_path:'/w/a',content:content.slice(0,100)}})
  f.result(2190,'p','c1',long.slice(0,500),{stdout:long,stderr:''}); f.result(2191,'p','c2','File created',{type:'create',filePath:'/w/a',content})
  await hook('PostToolUse',2200,{prompt_id:'p',tool_use_id:'c1',tool_name:'Bash',tool_response:{stdout:long.slice(0,2000),stderr:''}})
  await hook('PostToolUse',2201,{prompt_id:'p',tool_use_id:'c2',tool_name:'Write',tool_response:{type:'create'}})
  const [bash,write] = rows().filter(r => r.body.kind === 'tool-call')
  assert.equal(bash.body.state,'completed'); assert.equal(bash.shortened,true)
  assert.ok(long.startsWith(bash.body.output.head)); assert.equal(Buffer.byteLength(bash.body.output.head),16*1024)
  assert.equal(bash.body.output.truncated,true); assert.equal(bash.body.output.byteLength,Buffer.byteLength(long))
  assert.equal(write.body.input.content,content); assert.equal(write.body.output.head,'File created')
  const {item} = h.j.item({sessionId:'session-a',itemId:bash.itemId})
  assert.equal(item.body.output.head,long); assert.equal(item.body.output.truncated,false); assert.equal(item.shortened,undefined)
  assert.equal(h.j.item({sessionId:'session-a',itemId:'nothing'}).item,null)
  // The file is another one now: the rest cannot be had, and that is said instead of a short answer.
  f.start(); assert.throws(() => h.j.item({sessionId:'session-a',itemId:bash.itemId}),{code:'transcript_gone'})
})

test('子代理：名稱、類型、最後一步、結果各在一列上更新；CLI 沒了就不再說它還在做',async t => {
  const {f,hook,rows} = await setup(t), helper = () => rows().filter(r => r.body.blocks?.[1]?.type === 'subagent').map(r => r.body.blocks[1])
  await hook('UserPromptSubmit',2000,{prompt_id:'p',prompt:'go'})
  f.helper('h1',{agentType:'general-purpose',description:'count files',toolUseId:'c1'})
  await hook('SubagentStart',2100,{prompt_id:'p',agent_id:'h1',agent_type:'general-purpose'})
  await hook('SubagentStart',2101,{prompt_id:'p',agent_id:'h2',agent_type:'Explore'})
  await hook('PreToolUse',2200,{prompt_id:'p',agent_id:'h1',tool_use_id:'x',tool_name:'Bash',tool_input:{command:'ls'}})
  assert.deepEqual(helper().map(b => [b.label,b.agentType,b.state,b.operation?.toolName,b.operation?.input]),
    [['count files','general-purpose','working','Bash','ls'],['Explore','Explore','working',undefined,undefined]])
  await hook('PreToolUse',2300,{prompt_id:'p',agent_id:'h1',tool_use_id:'y',tool_name:'SubagentHandback',tool_input:{message:'1'}})
  await hook('SubagentStop',2400,{prompt_id:'p',agent_id:'h1',last_assistant_message:'one file'})
  assert.deepEqual([helper()[0].state,helper()[0].lastMessage,helper()[0].settledAt,helper()[0].operation.toolName],['completed','one file',2400,'Bash'])
  await hook('SessionEnd',2500)
  assert.equal(helper()[1].state,'unverifiable')
})

test('出錯的回合寫出 CLI 自己的說法，合成的錯誤句不再說一次；中斷由對話檔得知',async t => {
  const {f,hook,rows,words,sync} = await setup(t)
  await hook('UserPromptSubmit',2000,{prompt_id:'p',prompt:'go'})
  f.user(1990,'p','go'); f.fail(2090,'API Error: Rate limit reached',{error:'rate_limit'})
  await hook('StopFailure',2100,{prompt_id:'p',error:'rate_limit',last_assistant_message:'API Error: Rate limit reached'})
  assert.deepEqual(words(),['go','turn','status']); assert.equal(rows()[2].body.seatStop.reason,'API Error: Rate limit reached')
  assert.equal(rows()[1].body.state,'interrupted')
  await hook('UserPromptSubmit',5000,{prompt_id:'q',prompt:'again'})
  f.user(4990,'q','again'); f.user(5100,'q',[{type:'text',text:'[Request interrupted by user]'}],{interruptedMessageId:'m'}); sync()
  const cut = rows().filter(r => r.body.kind === 'turn')[1].body
  assert.deepEqual([cut.state,cut.outcome],['interrupted','cancellation'])
})

test('換了席位時還在等對話檔的回合，先照 hook 說的收好，不當成沒做完',async t => {
  const {h,f,hook,rows,words,sync} = await setup(t)
  await hook('UserPromptSubmit',2000,{prompt_id:'p',prompt:'go'})
  f.user(1990,'p','go')
  await hook('Stop',2300,{prompt_id:'p',last_assistant_message:'the end'})
  assert.deepEqual(words(),['go','turn'])
  h.names.delete('a'); h.x.add('a2'); h.names.set('a2','session-a'); sync()
  assert.deepEqual(words(),['go','turn','the end']); assert.equal(rows()[1].body.state,'completed')
})

test('讀不懂的行跳過、計數、明說；接著的話照樣讀到',async t => {
  const {f,hook,rows,sync} = await setup(t)
  await hook('UserPromptSubmit',2000,{prompt_id:'p',prompt:'go'})
  f.user(1990,'p','go'); f.note('mode'); f.raw('{broken\n'); f.put(f.base('assistant',2050,{message:{role:'assistant',parts:[]}}))
  f.say(2060,'still here'); sync()
  const notice = rows().find(r => r.body.kind === 'status')
  assert.match(notice.body.text,/2 行/); assert.match(notice.body.text,/2\.1\.358/)
  assert.ok(rows().some(r => r.body.blocks?.[0].text === 'still here'))
})

test('主機重開接著上次讀到的地方；接續的對話裡早先的行不會再說一次',async t => {
  const {h,f,time,hook,words} = await setup(t)
  await hook('UserPromptSubmit',2000,{prompt_id:'p',prompt:'go'})
  f.user(1990,'p','go'); f.say(500,'an older life'); f.say(2050,'before'); h.j.sync()
  h.j.close(); f.say(2060,'while away'); time.now = 9000; h.open()
  assert.deepEqual(words(),['go','turn','before','while away'])
  h.j.sync(); assert.equal(words().length,4)
})

test('檔案只讀不寫；一行沒寫完先不看；往回讀與往前讀認得同樣的行，跨過整塊也一樣',async t => {
  const f = transcript(t,CLI), long = 'x'.repeat(700_000)
  for (let i = 0; i < 5; i++) f.say(1000+i,i+long)
  const whole = f.size(); f.raw('{"type":"assis')
  const raw = readFileSync(f.path), {lines,next} = linesFrom(f.path,0), back = []
  assert.equal(next,whole); assert.equal(lines.length,5)
  assert.equal(linesBack(f.path,undefined,l => { back.unshift(l) }),whole)
  assert.deepEqual(back,lines)
  const few = []; linesBack(f.path,lines[3].at,l => { few.push(l.at); return few.length < 2 })
  assert.deepEqual(few,[lines[2].at,lines[1].at])
  const parts = []; for (let at = 0; at < whole;) { const got = linesFrom(f.path,at,1); parts.push(...got.lines); at = got.next }
  assert.deepEqual(parts,lines); assert.deepEqual(readFileSync(f.path),raw)
})

test('子代理的實際模型來自自己的完整回答，不是主會話或要求的模型',async t => {
  const {f,hook,rows} = await setup(t)
  f.say(2000,'waiting',{model:'main-model'})
  f.helper('h1',{model:'requested-alias',toolUseId:'c1'})
  f.helperRaw('h1',JSON.stringify({type:'attachment',text:'x'.repeat(240000)})+'\n')
  f.helperSay('h1','actual-model')
  await hook('SubagentStart',2100,{agent_id:'h1'})
  const row = rows().find(r => r.body.blocks?.[1]?.type === 'subagent')
  assert.equal(row.body.blocks[1].model,'actual-model')
  assert.equal(journalSchemas.AgentJournalRenderItemSchema.parse(row).body.blocks[1].model,'actual-model')
})

test('模型晚到，下一個事件補上；半行不先取，壞行略過',async t => {
  const {f,hook,rows} = await setup(t)
  const block = () => rows().find(r => r.body.blocks?.[1]?.type === 'subagent').body.blocks[1]
  f.helper('h1',{model:'alias',toolUseId:'c1'})
  f.helperRaw('h1','{"type":"user"}\n')
  await hook('SubagentStart',2100,{agent_id:'h1'})
  assert.equal(Object.hasOwn(block(),'model'),false)
  f.helperRaw('h1','{bad}\n{"type":"assistant","message":{"model":"late-model"}}')
  await hook('PreToolUse',2200,{agent_id:'h1',tool_use_id:'x1',tool_name:'Bash'})
  assert.equal(Object.hasOwn(block(),'model'),false)
  f.helperRaw('h1','\n')
  await hook('PostToolUse',2300,{agent_id:'h1',tool_use_id:'x1',tool_name:'Bash'})
  assert.equal(block().model,'late-model')
})

test('沒有實際回答模型時不放 model 鍵',async t => {
  const {f,hook,rows} = await setup(t)
  f.helper('meta',{model:'requested-alias'})
  f.helper('synthetic',{model:'requested-alias'})
  f.helperSay('synthetic','<synthetic>')
  f.helperRaw('nonanswer','{"type":"user","message":{"model":"not-actual"}}\n')
  for (const id of ['missing','meta','synthetic','nonanswer']) {
    await hook('SubagentStart',2100,{agent_id:id})
    await hook('SubagentStop',2200,{agent_id:id})
    const block = rows().find(r => r.body.blocks?.[1]?.id === id).body.blocks[1]
    assert.equal(Object.hasOwn(block,'model'),false)
  }
})

test('子代理最後一次實際模型勝出，合成錯誤不蓋掉它',async t => {
  const {f,hook,rows} = await setup(t)
  const block = () => rows().find(r => r.body.blocks?.[1]?.type === 'subagent').body.blocks[1]
  f.helper('h1',{model:'alias',toolUseId:'c1'})
  f.helperSay('h1','first-model')
  await hook('SubagentStart',2100,{agent_id:'h1'})
  assert.equal(block().model,'first-model')
  f.helperRaw('h1','x'.repeat(33*1024*1024)+'\n')
  f.helperSay('h1','last-model')
  f.helperSay('h1','<synthetic>')
  await hook('SubagentStop',2200,{agent_id:'h1'})
  assert.equal(block().model,'last-model')
})

// What the CLI writes for an agent a workflow started: one folder per run, beside the flat helpers.
function workflowSay(f,run,id,model) {
  const dir = join(f.root,CLI,'subagents','workflows',run); mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,`agent-${id}.meta.json`),JSON.stringify({agentType:'workflow-subagent',model:'requested-alias'}))
  appendFileSync(join(dir,`agent-${id}.jsonl`),JSON.stringify({type:'assistant',message:{model,role:'assistant',content:[{type:'text',text:'done'}]}})+'\n')
}

test('工作流派出的代理，列上帶它自己紀錄檔的實際模型',async t => {
  const {f,hook,rows} = await setup(t)
  f.say(2000,'waiting',{model:'main-model'})
  workflowSay(f,'wf_0a1b2c3d-4e5','w1','workflow-model')
  await hook('SubagentStart',2100,{agent_id:'w1',agent_type:'workflow-subagent'})
  const block = rows().find(r => r.body.blocks?.[1]?.type === 'subagent').body.blocks[1]
  assert.equal(block.model,'workflow-model')
})

test('工作流代理晚到的完整回答隨事件補上，最後的實際模型勝出',async t => {
  const {f,hook,rows} = await setup(t)
  const run = 'wf_a1-b2', block = () => rows().find(r => r.body.blocks?.[1]?.id === 'late').body.blocks[1]
  f.say(2000,'waiting',{model:'main-model'})
  await hook('SubagentStart',2100,{agent_id:'late'})
  assert.equal(Object.hasOwn(block(),'model'),false)
  workflowSay(f,run,'late','<synthetic>')
  await hook('PreToolUse',2200,{agent_id:'late',tool_use_id:'x',tool_name:'Bash'})
  assert.equal(Object.hasOwn(block(),'model'),false)
  workflowSay(f,run,'late','first-model')
  await hook('PostToolUse',2300,{agent_id:'late',tool_use_id:'x',tool_name:'Bash'})
  assert.equal(block().model,'first-model')
  appendFileSync(join(f.root,CLI,'subagents','workflows',run,'agent-late.jsonl'),'{"type":"assistant","message":{"model":"last-model"}}')
  await hook('PreToolUse',2400,{agent_id:'late',tool_use_id:'y',tool_name:'Bash'})
  assert.equal(block().model,'first-model')
  appendFileSync(join(f.root,CLI,'subagents','workflows',run,'agent-late.jsonl'),'\n')
  workflowSay(f,run,'late','<synthetic>')
  await hook('SubagentStop',2500,{agent_id:'late'})
  assert.equal(block().model,'last-model')
})

test('工作流的要求模型、合成回答與不存在的紀錄都不放 model 鍵',async t => {
  const {f,hook,rows} = await setup(t), run = 'wf_a1-b2'
  const dir = join(f.root,CLI,'subagents','workflows',run); mkdirSync(dir,{recursive:true})
  writeFileSync(join(dir,'agent-meta.meta.json'),JSON.stringify({model:'requested-alias'}))
  workflowSay(f,run,'synthetic','<synthetic>')
  appendFileSync(join(dir,'agent-nonanswer.jsonl'),'{"type":"user","message":{"model":"not-actual"}}\n')
  for (const id of ['meta','synthetic','missing','nonanswer']) {
    await hook('SubagentStart',2100,{agent_id:id})
    await hook('SubagentStop',2200,{agent_id:id})
    assert.equal(Object.hasOwn(rows().find(r => r.body.blocks?.[1]?.id === id).body.blocks[1],'model'),false)
  }
})

test('只從本會話的正確工作流讀取指定代理',async t => {
  const {f,hook,rows} = await setup(t)
  const other = transcript(t,CLI)
  workflowSay(other,'wf_00-00','target','other-model')
  workflowSay(other,'wf_00-00','foreign','private-model')
  workflowSay(f,'wf_aa-bb','different','wrong-model')
  workflowSay(f,'wf_cc-dd','target','right-model')
  for (const id of ['target','foreign']) await hook('SubagentStart',2100,{agent_id:id})
  const block = id => rows().find(r => r.body.blocks?.[1]?.id === id).body.blocks[1]
  assert.equal(block('target').model,'right-model')
  assert.equal(Object.hasOwn(block('foreign'),'model'),false)
})
