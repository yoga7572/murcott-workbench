import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { realpathSync } from 'node:fs'
import { registerBotsRpc } from '../core/bots/rpc.mjs'
import { fixture } from './bots-fixtures/catalog.mjs'
import { ownerWire } from './bots-fixtures/wire.mjs'

const botEvent = {type:'botsChanged',kinds:['bot']}, repoEvent = {type:'reposChanged'}
test('private RPC: actual replies and ordered invalidations reflect committed catalog state', async t => {
  const w = ownerWire(); t.after(w.close)
  const seen = []
  const f = fixture(t,{emit:e => {seen.push([e,bots.list().length,bots.folders().length]); w.emit(e)}})
  const bots = f.open()
  registerBotsRpc(w.host,bots); await w.subscribe()
  const {bot} = await w.ok('bots.create',{name:'Lime',agent:'codex'})
  assert.deepEqual(w.notices(),[repoEvent,botEvent]); assert.deepEqual(seen,[[repoEvent,1,1],[botEvent,1,1]])
  assert.deepEqual(await w.ok('bots.list'),{bots:[bot]}); assert.deepEqual(w.notices(),[])
  const where = {botId:bot.id}
  const {bot:renamed} = await w.ok('bots.update',{...where,updates:{name:'Cherry'}})
  assert.equal(renamed.name,'Cherry'); assert.deepEqual(w.notices(),[repoEvent,botEvent])
  const {bot:paused} = await w.ok('bots.update',{...where,updates:{paused:true}})
  assert.equal(paused.paused,true); assert.deepEqual(w.notices(),[botEvent])
  const {groups:[g]} = await w.ok('projectGroup.list',{})
  assert.deepEqual(g,{id:g.id,name:'Bots',parentPath:realpathSync(f.homesRoot),parentGroupId:null,
    createdFrom:'manual',botHomesOnly:true,tabOrder:0,isCollapsed:true,color:null,createdAt:bot.createdAt,updatedAt:bot.createdAt})
  const folder = {id:bot.folderWorkspaceId,projectGroupId:g.id,name:'Cherry',
    folderPath:join(realpathSync(f.homesRoot),'lime'), linkedTask:null,comment:'',
    isArchived:false,isUnread:false,isPinned:false,sortOrder:0,createdWithAgent:'codex',
    lastActivityAt:bot.createdAt,createdAt:bot.createdAt,updatedAt:renamed.updatedAt}
  assert.deepEqual(await w.ok('folderWorkspace.list'),{folderWorkspaces:[folder]})
  const {bot:resumed} = await w.ok('bots.update',{...where,updates:{paused:false}})
  assert.equal(resumed.paused,false); assert.deepEqual(w.notices(),[botEvent])
  assert.deepEqual(await w.ok('bots.delete',where),{deleted:true})
  assert.deepEqual(w.notices(),[repoEvent,botEvent]); assert.deepEqual(seen.slice(-2),[[repoEvent,0,0],[botEvent,0,0]])
  assert.deepEqual(await w.ok('folderWorkspace.list'),{folderWorkspaces:[]})
  assert.deepEqual(await w.ok('projectGroup.list'),{groups:[]})
  assert.deepEqual(await w.ok('bots.list'),{bots:[]})
})
test('malformed and unsupported RPCs have distinct wire errors, never change or announce facts', async t => {
  const w = ownerWire(); t.after(w.close)
  registerBotsRpc(w.host,fixture(t,{emit:w.emit}).open()); await w.subscribe()
  const {bot} = await w.ok('bots.create',{name:'Seed'}), id = bot.id
  for (const [method,params,code] of [
    ['bots.list',false],['folderWorkspace.list',[]],['projectGroup.list',{q:1}],
    ['bots.create',{agent:'codex'}],['bots.create',{name:'A',agent:'bad'}],
    ['bots.update',{botId:id,updates:5}],['bots.update',{botId:id,updates:{paused:'yes'}}],
    ['bots.delete',{botId:4}],['bots.delete',{botId:id,deleteFolder:'yes'}],
    ['bots.create',{name:'x',fromTemplate:null},'not_supported'],
    ['bots.update',{botId:id,updates:{agent:'codex'}},'not_supported'],
    ['bots.update',{botId:'missing',updates:{paused:false}},'bot_not_found']
  ]) {
    const r = await w.send(method,params)
    assert.equal(r.ok,false); assert.equal(r.error.code,code ?? 'invalid_params',method)
    assert.deepEqual(w.notices(),[])
  }
  assert.deepEqual(await w.ok('bots.list'),{bots:[bot]})
})
test('registration covers exactly these methods on the private host; the chat only when it can be opened', t => {
  const handlers = new Map()
  const bots = fixture(t).open(), names = ['bots.create','bots.delete','bots.list','bots.update',
    'folderWorkspace.list','folderWorkspace.show','folderWorkspace.getPathStatus','folderWorkspace.update',
    'folderWorkspace.create','folderWorkspace.delete','projectGroup.list','bots.chatTree','bots.activity','bots.items.owner.list',
    'bots.tools.list','bots.chats.own','bots.upNext.unseen','pairedServerAsks.list','bots.access.list',
    'bots.slack.state','bots.linear.state','bots.github.state','bots.telegram.state','bots.lark.state',
    'bots.discord.state','bots.composio.status','bots.items.owner.opened','pairedServerAsks.servers',
    'agentSession.restartResumable','agentSession.restartLaunchSettled']
  const streams = [], host = {method:(n,h) => handlers.set(n,h),stream:n => streams.push(n)}
  registerBotsRpc(host,bots)
  assert.deepEqual(streams,['folderWorkspace.create'])
  assert.deepEqual([...handlers.keys()].sort(),names.sort())
  registerBotsRpc(host,bots,{chats:{open() {}}})
  assert.deepEqual([...handlers.keys()].sort(),[...names,'bots.chat.open'].sort())
  assert.throws(() => handlers.get('bots.create')({name:'fake',caller:{kind:'desktop'}},{caller:{kind:'bot'}}),
    {code:'forbidden'})
  registerBotsRpc(host,bots,{presence:botId=>({botId})})
  const home = handlers.get('bots.chat.presence')
  for (const kind of ['paired-device','bot'])
    assert.throws(() => home({botId:'lime'},{caller:{kind}}),{code:'forbidden'})
  assert.throws(() => home({botId:'lime',sessionId:'different'}),{code:'invalid_params'})
  assert.deepEqual(home({botId:'lime'},{caller:{kind:'desktop'}}),{botId:'lime'})
})
