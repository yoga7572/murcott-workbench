import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync,mkdirSync,readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRpcHost } from '../core/rpc/host.mjs'
import { registerAbilities } from '../core/session/abilities.mjs'
import { createNativeChat } from '../core/session/native-chat.mjs'
import { fixture,samples } from './seat-fixtures/driver.mjs'
import { transcript } from './session-fixtures/transcript.mjs'
import { until } from './patience.mjs'

const CLI = samples[0].session_id
const words = page => page.messages.map(m => m.blocks.map(b => b.text ?? b.name ?? b.output ?? b.path ?? b.type).join('|'))
async function setup(t) {
  const x = fixture(t), f = transcript(t,CLI), chat = createNativeChat({driver:x.d,every:10})
  t.after(() => chat.close())
  const hook = async (name,fields = {}) => { x.put(name,{transcript_path:f.path,...fields}); await x.tick() }
  await hook('SessionStart')
  const ask = more => ({agent:'claude',sessionId:CLI,...more})
  return {x,f,chat,hook,ask}
}

test('專案裡 CLI 分頁的對話讀得到，照檔案順序分頁；改檔的結果帶著差異',async t => {
  const {f,chat,ask} = await setup(t)
  f.user(1,'p','fix the price'); f.say(2,'step one'); f.call(3,'c','Edit',{file_path:'/w/a'})
  f.result(4,'p','c','updated',{filePath:'/w/a',structuredPatch:[{oldStart:1,oldLines:1,newStart:1,newLines:1,lines:['-1','+2']}]})
  f.note('mode'); f.say(5,'done',{stop_reason:'end_turn'})
  const page = chat.readSession(ask())
  assert.deepEqual(words(page),['fix the price','step one','Edit','updated','done']); assert.equal(page.hasMore,false)
  assert.deepEqual(page.messages[3].blocks[0].editPatch.hunks[0].lines,['-1','+2']); assert.equal(page.lifecycle.state,'completed')
  const last = chat.readSession(ask({limit:2})); assert.deepEqual(words(last),['updated','done']); assert.equal(last.hasMore,true)
  const older = chat.readSession(ask({limit:9,beforeOffset:last.beforeOffset}))
  assert.deepEqual(words(older),['fix the price','step one','Edit']); assert.equal(older.hasMore,false)
})

test('只讀這個視窗開的席位的那一個檔：頁面給的路徑不算數，別的對話明確拒絕',async t => {
  const {f,chat,ask} = await setup(t), other = transcript(t,'other')
  f.say(1,'mine'); other.say(1,'private')
  assert.deepEqual(words(chat.readSession(ask({transcriptPath:other.path}))),['mine'])
  assert.throws(() => chat.readSession(ask({sessionId:'other',transcriptPath:other.path})),/No tab of this window/)
  assert.throws(() => chat.readSession(ask({agent:'codex'})),/cannot read the conversations of codex/)
  const x = fixture(t); x.put('SessionStart',{transcript_path:other.path}); await x.tick()
  assert.throws(() => createNativeChat({driver:x.d}).readSession(ask()),/has not said where/)
})

test('訂閱：檔還沒有時先說在等；之後每寫一行就到；檔被換掉重給整頁',async t => {
  const {f,chat,ask} = await setup(t), frames = []
  assert.equal(chat.readSession(ask()).notFound,true)
  const stop = chat.subscribe(ask(),e => frames.push(e))
  assert.deepEqual(frames,[{type:'snapshot',messages:[],hasMore:false,pending:true}])
  f.user(1,'p','hi'); await until(() => frames.length > 1); assert.deepEqual([frames[1].type,...words(frames[1])],['snapshot','hi'])
  f.raw('{"type":"assistant"'); f.raw(',"uuid":"z","timestamp":"1970-01-01T00:00:01Z","message":{"role":"assistant","content":[{"type":"text","text":"in two parts"}]}}\n')
  await until(() => frames.length > 2); assert.deepEqual([frames[2].type,...words(frames[2])],['appended','in two parts'])
  assert.equal(readFileSync(f.path,'utf8').split('\n').length,3)
  f.start(); await until(() => frames.at(-1).type === 'replacement')
  stop(); const n = frames.length; f.say(3,'nobody listens'); await new Promise(r => setTimeout(r,60)); assert.equal(frames.length,n)
})

test('子代理放在叫它的那一步旁邊，狀態變了同一列重送',async t => {
  const {f,chat,ask,hook} = await setup(t), frames = []
  f.user(1,'p','go'); f.call(2,'c1','Agent',{description:'count files'}); f.say(3,'waiting')
  f.helper('h1',{agentType:'Explore',description:'count files',toolUseId:'c1'})
  await hook('UserPromptSubmit',{prompt_id:'p',prompt:'go'}); await hook('SubagentStart',{prompt_id:'p',agent_id:'h1',agent_type:'Explore'})
  chat.subscribe(ask(),e => frames.push(e))
  assert.deepEqual(frames[0].messages.map(m => m.role),['user','assistant','system','assistant'])
  const row = frames[0].messages[2]; assert.equal(row.blocks[1].state,'working')
  await hook('SubagentStop',{prompt_id:'p',agent_id:'h1',last_assistant_message:'3'})
  await until(() => frames.length > 1)
  assert.equal(frames[1].messages[0].id,row.id); assert.equal(frames[1].messages[0].transcriptOrder,row.transcriptOrder)
  assert.deepEqual([frames[1].messages[0].blocks[1].state,frames[1].messages[0].blocks[1].lastMessage],['completed','3'])
})

test('讀不懂的行在畫面上說出來；整份都不懂就說這一頁讀不了',async t => {
  const {f,chat,ask} = await setup(t)
  f.raw('nonsense\n'); f.put(f.base('user',1,{message:'moved elsewhere'}))
  assert.match(chat.readSession(ask()).error,/2 行.*2\.1\.358/)
  f.say(3,'readable'); const page = chat.readSession(ask())
  assert.equal(page.messages.at(-1).blocks[0].text,'readable'); assert.match(page.messages.at(-2).blocks[0].text,/2 行/)
})

test('主機沒有的聊天能力一項也不宣稱；沒做的訂閱明確拒絕並給原因',async t => {
  const host = createRpcHost(), answers = []
  registerAbilities(host,{agents:{installed:async () => ['claude']},pictures:true})
  const c = host.connection({sendText:s => answers.push(JSON.parse(s))}); t.after(() => c.onClose())
  const call = async (method,params = {},stream) => { await c.onText(JSON.stringify({id:String(answers.length),method:'agentSession.'+method,params,stream})); return answers.at(-1) }
  const {agents} = (await call('agents')).result
  assert.deepEqual(agents.map(a => a.agent),['claude'])
  assert.deepEqual(Object.entries(agents[0].capabilities).filter(([,v]) => v === true).map(([k]) => k),['imagePrompts'])
  for (const agent of ['claude','codex']) {
    const {result} = await call('createSupport',{worktree:'id:x',agent})
    assert.equal(result.supported,false); assert.match(result.reason,/terminal tab/)
  }
  for (const name of ['subscribeAvailability','subscribeTurnCompletions']) {
    const a = await call(name,{},true); assert.equal(a.ok,false); assert.equal(a.error.code,'method_not_found'); assert.match(a.error.message,/does not report/)
  }
})

test('原生聊天的子代理同一列補上實際模型，結束時更新為最後的模型',async t => {
  const {f,chat,ask,hook} = await setup(t), frames = []
  f.user(1,'p','go'); f.call(2,'c1','Agent',{description:'count files'}); f.say(3,'waiting',{model:'main-model'})
  f.helper('h1',{agentType:'Explore',description:'count files',toolUseId:'c1',model:'requested-alias'})
  await hook('SubagentStart',{agent_id:'h1'})
  chat.subscribe(ask(),e => frames.push(e))
  const id = 'subagent:h1', row = frame => frame.messages.find(m => m.id === id)
  assert.equal(Object.hasOwn(row(frames[0]).blocks[1],'model'),false)
  f.helperSay('h1','helper-model')
  await hook('PreToolUse',{agent_id:'h1',tool_use_id:'x',tool_name:'Bash'})
  await until(() => frames.some(frame => row(frame)?.blocks[1].operation?.toolName === 'Bash'))
  assert.equal(row(frames.at(-1)).blocks[1].model,'helper-model')
  f.helperSay('h1','last-model')
  await hook('SubagentStop',{agent_id:'h1'})
  await until(() => frames.some(frame => row(frame)?.blocks[1].state === 'completed'))
  assert.equal(row(frames.at(-1)).blocks[1].model,'last-model')
  assert.equal(row(chat.readSession(ask())).blocks[1].model,'last-model')
})

test('原生聊天也帶出工作流代理的實際模型',async t => {
  const {f,chat,ask,hook} = await setup(t), frames = []
  f.user(1,'p','go'); f.say(3,'waiting',{model:'main-model'})
  const dir = join(f.root,CLI,'subagents','workflows','wf_0a1b2c3d-4e5'); mkdirSync(dir,{recursive:true})
  appendFileSync(join(dir,'agent-w1.jsonl'),JSON.stringify({type:'assistant',message:{model:'workflow-model',role:'assistant',content:[{type:'text',text:'done'}]}})+'\n')
  await hook('SubagentStart',{agent_id:'w1',agent_type:'workflow-subagent'})
  chat.subscribe(ask(),e => frames.push(e))
  assert.equal(frames[0].messages.find(m => m.id === 'subagent:w1').blocks[1].model,'workflow-model')
})
