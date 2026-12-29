import test from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { fixture } from './bots-fixtures/catalog.mjs'

// Independent wire checklist: shared/bots/bot-record-schemas.ts BotSchema (153 onward),
// BotNotificationsSchema and shared/bots/bot-agents.ts BOT_AGENTS, in the supplied reference.
const record = { id:'string', name:'string', hostId:'string', folder:'string', folderWorkspaceId:'string',
  agent:'string', avatar:'nullable-string', paused:'boolean', notifications:'object', members:'array',
  slack:'null', linear:'null', github:'null', chatSessionId:'null', createdAt:'number', updatedAt:'number' }
const allowed = ('claude codex antigravity grok opencode omp pi cursor hermes copilot opencode2 kimi ' +
  'kiro aug goose kilo mimo-code gemini droid qwen-code cline devin codebuddy dsh qoder-cn').split(' ')
function shape(b) {
  for (const [k,type] of Object.entries(record)) {
    assert.ok(Object.hasOwn(b,k),k)
    if (type === 'null') assert.equal(b[k],null,k)
    else if (type === 'nullable-string') assert.ok(b[k] === null || typeof b[k] === 'string', k)
    else if (type === 'array') assert.deepEqual(b[k],[],k)
    else assert.equal(typeof b[k],type,k)
  }
  assert.ok(b.id && b.folderWorkspaceId && b.name.length <= 64 && b.name.length)
  assert.match(b.folder,/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  assert.equal(b.hostId,'local'); assert.ok(allowed.includes(b.agent))
  assert.deepEqual(Object.keys(b.notifications).sort(),['couldNotFinish','needsPermission','taskComplete'])
  for (const v of Object.values(b.notifications)) assert.equal(typeof v,'boolean')
}

test('all agent enum members produce complete records; roster is a projection of persisted facts', t => {
  const f = fixture(t), bots = f.open()
  for (const agent of allowed) {
    const b = bots.create({ name: agent, agent }); shape(b)
    assert.equal(b.agent, agent); assert.deepEqual(Object.keys(b).sort(), Object.keys(record).sort())
  }
  assert.equal(bots.list().length, allowed.length)
  const first = bots.list()[0]
  assert.deepEqual(bots.roster.list()[0], { id:first.id, name:'claude', agent:'claude', hostId:'local',
    avatar:null, avatarColor:null, avatarOutfit:null, paused:false })
  bots.list()[0].members.push('not stored')
  assert.deepEqual(bots.list()[0].members, [])
})

test('edit and reopen: stable identities, case-insensitive names and first free blank-name suffix', t => {
  const f = fixture(t); let b = f.open()
  const a = b.create({ name:' new BOT ', agent:'pi', launch:{model:'m',options:{effort:'low'}},
    permissionMode:'ask', avatar:'🐯', avatarColor:'#ff00aa', avatarOutfit:'blue-cap' })
  const other = b.create({ name:'   ' }); assert.equal(other.name,'New bot 2')
  assert.throws(() => b.create({ name:'NEW BOT' }), {code:'bot_name_taken'})
  assert.throws(() => b.update({ botId:a.id, updates:{name:'NEW BOT 2'} }), {code:'bot_name_taken'})
  const oldPath = b.homes.pathOf(a.folderWorkspaceId)
  const edit = b.update({ botId:a.id, updates:{name:' Here ',paused:true,avatar:null,avatarColor:null,avatarOutfit:null} })
  assert.equal(edit.name,'Here'); assert.equal(edit.paused,true); assert.equal(edit.avatar,null)
  assert.equal(edit.avatarColor,null); assert.equal(edit.avatarOutfit,null)
  assert.deepEqual(edit.launch,a.launch); assert.equal(edit.permissionMode,'ask')
  assert.equal(edit.createdAt,a.createdAt); assert.ok(edit.updatedAt > edit.createdAt)
  assert.equal(b.folders()[0].name,'Here')
  const groups = b.groups(), rows = b.folders()
  f.close(); b = f.open()
  assert.deepEqual(b.list(),[edit,other]); assert.deepEqual(b.groups(),groups); assert.deepEqual(b.folders(),rows)
  assert.equal(b.roster.list()[0].paused,true); assert.equal(b.homes.pathOf(a.folderWorkspaceId),oldPath)
  assert.equal(b.update({botId:a.id,updates:{paused:false}}).paused,false)
  assert.deepEqual(b.delete({botId:a.id}),{deleted:true}); f.close(); b = f.open()
  assert.deepEqual(b.list(),[other]); assert.equal(b.homes.pathOf(a.folderWorkspaceId),null)
})

test('the place of a member in the side list is kept across runs; anything but a place is refused', t => {
  const f = fixture(t); let bots = f.open()
  const [a, b] = ['Ash', 'Birch'].map(name => bots.create({ name }))
  assert.equal(bots.update({ botId: a.id, updates: { sidebarOrder: 1 } }).sidebarOrder, 1)
  bots.update({ botId: b.id, updates: { sidebarOrder: 0 } })
  const places = () => bots.list().map(x => [x.name, x.sidebarOrder])
  f.close(); bots = f.open()
  assert.deepEqual(places(), [['Ash', 1], ['Birch', 0]])
  // Another change leaves the place alone.
  bots.update({ botId: a.id, updates: { name: 'Alder' } })
  assert.deepEqual(places(), [['Alder', 1], ['Birch', 0]])
  const before = bots.list()
  for (const sidebarOrder of ['1', null, true, -1, 1.5, NaN, Infinity, [0], {}])
    assert.throws(() => bots.update({ botId: a.id, updates: { sidebarOrder } }), { code: 'invalid_params' }, String(sidebarOrder))
  assert.throws(() => bots.create({ name: 'x', sidebarOrder: 1 }), { code: 'not_supported' })
  assert.deepEqual(bots.list(), before)
})

test('validation rejects unsupported fields and malformed input without side effects', t => {
  const f = fixture(t), bots = f.open()
  for (const p of [{}, {name:4}, {name:'abc\u007f'}, {name:'\nx'}, {name:'x'.repeat(65)},
    {name:'x', agent:'not-an-agent'}, {name:'x',launch:'m'}, {name:'x',launch:{options:{fastMode:'yes'}}},
    {name:'x',permissionMode:'na'}, {name:'x',avatarColor:'white'}, {name:'x',avatarOutfit:'Bad'}])
    assert.throws(() => bots.create(p), {code:'invalid_params'})
  for (const k of ['projectId','fromTemplate','fromOffer','fromShare','takingOver','handOff','seed','unknown'])
    assert.throws(() => bots.create({name:'x',[k]:null}),{code:'not_supported'})
  // Well-formed, but Claude Code cannot be started with it.
  assert.throws(() => bots.create({name:'x',launch:{options:{interactionMode:'plan'}}}),{code:'invalid_argument'})
  assert.deepEqual(f.events,[]); assert.deepEqual(readdirSync(f.homesRoot),[])
  const b = bots.create({name:'Stable'}), before = f.events.slice()
  for (const k of ['members','slack','agent','notifications','launch','permissionMode','unknown'])
    assert.throws(() => bots.update({botId:b.id,updates:{[k]:true}}),{code:'not_supported'})
  for (const updates of [{name:' '},{name:'x'.repeat(65)},{paused:0},{avatar:4},{setupEdit:true}])
    assert.throws(() => bots.update({botId:b.id,updates}),{code:'invalid_params'})
  assert.deepEqual(bots.list(),[b]); assert.deepEqual(f.events,before)
})
test('model edits are local to Claude and never silently drop incompatible launch settings', t => {
  const f = fixture(t), bots = f.open()
  const other = bots.create({ name: 'Elsewhere', agent: 'codex' })
  const fast = bots.create({ name: 'Fast', launch: { model: 'opus', options: { fastMode: 'true' } } })
  const ready = bots.create({ name: 'Ready', launch: { model: 'sonnet', options: { effort: 'high' } } })
  const before = bots.list(), notices = f.events.length
  const change = (bot, setupEdit) => bots.update({ botId: bot.id, updates: { name: 'Changed', setupEdit } })
  for (const model of [false, 1, '', 'opus --help', 'custom', undefined])
    assert.throws(() => change(ready, { model }), { code: 'invalid_params' })
  for (const field of ['effort','agent','permissionMode','options'])
    assert.throws(() => change(ready, { model: 'opus', [field]: null }), { code: 'not_supported' })
  assert.throws(() => change(other, { model: 'opus' }), { code: 'not_supported' })
  assert.throws(() => change(fast, { model: 'sonnet' }), { code: 'invalid_argument' })
  assert.throws(() => change(ready, { model: 'haiku' }), { code: 'invalid_argument' })
  assert.deepEqual(bots.list(), before)
  assert.equal(f.events.length, notices)
  assert.deepEqual(change(ready, { model: null }).launch, { options: { effort: 'high' } })
  const plain = bots.create({ name: 'Plain' })
  const pick = model => bots.update({ botId: plain.id, updates: { setupEdit: { model } } })
  assert.deepEqual(pick('haiku').launch, { model: 'haiku' })
  assert.equal(Object.hasOwn(pick(null), 'launch'), false)
})
test('in-use deletion refuses before either record or directory changes', t => {
  let busy = true
  const f = fixture(t,{inUse:() => busy}), bots = f.open(), b = bots.create({name:'Member'})
  assert.throws(() => bots.delete({botId:b.id,deleteFolder:true}),{code:'bot_in_use'})
  assert.deepEqual(bots.list(),[b]); assert.ok(bots.homes.pathOf(b.folderWorkspaceId))
  busy = false; bots.delete({botId:b.id})
  assert.throws(() => bots.delete({botId:b.id}),{code:'bot_not_found'})
})
