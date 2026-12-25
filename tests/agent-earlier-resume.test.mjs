import test from 'node:test'
import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { openEarlier } from '../core/agent/earlier.mjs'
import { openEarlierResume } from '../core/agent/earlier-resume.mjs'
import { world } from './agent-fixtures/world.mjs'
import { registerPaneRpc } from '../core/pane/rpc.mjs'

async function setup(t, usual = false) {
  const w = await world(t), root = await fs.realpath(w.root), config=join(root,usual ? '.claude' : 'config'), sid=randomUUID()
  const dir = join(config,'projects',root.replace(/[^a-zA-Z0-9]/g,'-')), file = join(dir,sid+'.jsonl')
  await fs.mkdir(dir,{recursive:true}); await fs.writeFile(file,JSON.stringify({cwd:root,type:'user',entrypoint:'cli',message:{content:'A question'}})+'\n')
  const key='r::'+root, places=[{id:key,root}], obs={list:[]}
  const history=openEarlier({env:{...(usual ? {} : {CLAUDE_CONFIG_DIR:config}),HOME:root},places:()=>places,held:()=>w.agents.heldSessions()})
  t.after(()=>history.close())
  const service=openEarlierResume({history,tabs:w.tabs,agents:w.agents,processes:()=>obs.list})
  const methods = new Map()
  registerPaneRpc({method:(k,f)=>methods.set(k,f),stream(){}},{tabs:w.tabs,terminals:{},ensure:service.ensure})
  const p={kind:'explicit', agent:'claude', worktree:'id:'+key,providerSession:{key:'session_id',id:sid},presentation:'background'}
  const call=(more={})=>methods.get('terminal.ensureAgentSession')({...p,...more})
  const reg=async (pid, txt) => {await fs.mkdir(join(config,'sessions'),{recursive:true}); await fs.writeFile(join(config,'sessions',pid+'.json'),txt ?? JSON.stringify({cwd:root,sessionId:sid}))}
  return {w, config, root, sid, file, key, places, obs, history, methods, p, call, reg}
}
test('explicit RPC resumes once, returns an existing pane and reopens under the same home', async t=>{
  const f=await setup(t)
  const row=(await f.history.list()).sessions[0]
  assert.deepEqual(await f.history.prepare(row),{useRealCodexHome:false})
  const [a,b]=await Promise.all([f.call(),f.call()])
  assert.equal(a.disposition,'created');assert.equal(b.disposition,'adopted')
  assert.deepEqual(a.terminal,b.terminal);assert.ok(a.terminal.handle.startsWith('term_'));assert.equal(a.terminal.worktreeId,f.key)
  assert.deepEqual((await f.call()).terminal,a.terminal);assert.equal(f.w.created.length,1)
  assert.equal(f.w.created[0].argv[4],f.sid);assert.equal(f.w.created[0].env.CLAUDE_CONFIG_DIR,f.config)
  assert.ok(f.w.created[0].argv.includes('--settings'));assert.ok(f.w.created[0].env.MURCOTT_BEGAN)
  assert.deepEqual((await f.history.list()).sessions,[])
  await f.w.tabs.closeTab({worktree:f.key,tabId:a.terminal.tabId})
  assert.equal((await f.w.tabs.reopen({worktree:f.key})).reopened,true)
  assert.equal(f.w.created[1].argv[4],f.sid);assert.equal(f.w.created[1].env.CLAUDE_CONFIG_DIR,f.config)
})
test('the actual shell line falls back in its own terminal after the fake CLI refuses',async t=>{
  const f=await setup(t), cli=join(f.root,'claude'), trace=join(f.root,'attempts')
  await fs.writeFile(cli,'#!/bin/sh\nprintf "%s\\n" "$1" >> "$TRACE"\n[ "$1" != --resume ]\n',{mode:0o700})
  f.w.installed={claude:cli};await f.w.agents.refresh()
  await f.call({resumeCommand:'not a command to execute'})
  const {argv,env}=f.w.created[0]
  const ran=spawnSync(argv[0],argv.slice(1),{env:{...env,HOME:f.root,PATH:'/usr/bin:/bin',TRACE:trace},encoding:'utf8'})
  assert.equal(ran.status,0);assert.match(ran.stdout,/could not be continued/)
  assert.equal(await fs.readFile(trace,'utf8'),'--resume\n--settings\n');assert.equal(f.w.created.length,1)
})
test('a live registration refuses without launching, including a shorter rewrite with trailing bytes',async t=>{
  const f=await setup(t), pid=321
  await f.reg(pid,JSON.stringify({sessionId:f.sid,cwd:f.root})+'}}old')
  f.obs.list=[{pid,name:'/bin/claude'}]
  await assert.rejects(f.call(),e=>e.code==='agent_session_conflict'&&e.message.includes('open in another terminal')&&e.message.includes(f.root)&&e.message.includes('321'))
  assert.equal(f.w.created.length,0)
})
for (const [what,name] of [['dead',null],['reused','unrelated']]) test(what+' pid is not the registered Claude',async t=>{
  const f=await setup(t)
  await f.reg(321);f.obs.list=name?[{pid:321,name}]:[]
  assert.equal((await f.call()).disposition,'created');assert.equal(f.w.created.length,1)
})
test('unverifiable process ownership is not permission to launch', async t=>{
  const f=await setup(t)
  await f.reg(321)
  for(const list of [null,[{pid:321,name:'node'}]]) {
    f.obs.list=list
    await assert.rejects(f.call(),{code:'agent_session_ownership_unknown'})
  }
  assert.equal(f.w.created.length,0)
})
test('no raw commands, paths, unregistered targets, other kinds or generic creation',async t=>{
  const f=await setup(t)
  for(const p of [{kind:'automatic'},{agent:'other'},{providerSession:{key:'session_id',id:'--not-an-id'}},
    {providerSession:{key:'session_id',id:randomUUID()}},{agentArgs:'--not-an-option'},{worktree:'unregistered'},
    {accountEnv:{CLAUDE_CONFIG_DIR:'elsewhere'}}]) await assert.rejects(f.call(p),{code:'agent_session_resume_not_authorized'})
  const row=(await f.history.list()).sessions[0]
  await assert.rejects(f.history.prepare({...row,filePath:f.root}),{code:'agent_session_resume_not_authorized'})
  for (const method of ['terminal.create','terminal.createAgentSession']) assert.throws(()=>f.methods.get(method)({}),{code:'not_built'})
  f.places.splice(0)
  await assert.rejects(f.call(),{code:'agent_session_resume_not_authorized'});assert.equal(f.w.created.length,0)
})
test('reopening after an external Claude takes the session refuses instead of stealing it',async t=>{
  const f=await setup(t), result=await f.call()
  await f.w.tabs.closeTab({worktree:f.key,tabId:result.terminal.tabId})
  f.obs.list=[{pid:432,name:'claude'}];await f.reg(432)
  await assert.rejects(f.w.tabs.reopen({worktree:f.key}),{code:'agent_session_conflict'})
  assert.equal(f.w.created.length,1)
  f.obs.list=[];assert.equal((await f.w.tabs.reopen({worktree:f.key})).reopened,true)
})
test('a workspace removed during the ownership check does not launch',async t=>{
  const f=await setup(t);await f.reg(432)
  Object.defineProperty(f.obs,'list',{get(){f.places.length=0;return []}})
  await assert.rejects(f.call(),{code:'agent_session_resume_not_authorized'})
  assert.equal(f.w.created.length,0)
})
test('a CLI in its usual place is not told where that is',async t=>{
  const f=await setup(t,true);assert.equal((await f.call()).disposition,'created')
  assert.equal(f.w.created[0].argv[4],f.sid);assert.ok(!('CLAUDE_CONFIG_DIR' in f.w.created[0].env))
})
