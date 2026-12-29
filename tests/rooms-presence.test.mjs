import test from 'node:test'
import assert from 'node:assert/strict'
import { homePresence, roomPresence } from '../core/rooms/presence.mjs'

const member = {botId:'member', sessionId:'thread-1'}
const seat = {id:'seat-1', state:'permission', prompt:'private', permission:{tool:'private'}, cwd:'/not-for-the-page'}
const target = {worktreeId:'folder:group', tabId:'seat-1', leafId:'a'}
function harness(inspect, data = seat) {
  const group = {folderWorkspaceId:'group', members:[member]}
  let current = 'seat-1'
  const read = roomPresence({workspace:id=>'folder:'+id, seats:{seatOf:()=>current}, driver:{seats:()=>[data]},
    tabs:{memberPane: async (here, got) => { assert.equal(here,target.worktreeId); assert.equal(data,got); return inspect() }}})
  return {group, move() {current = 'seat-2'}, async load() {return (await read(()=>group)).members}}
}

test('room presence includes only a verified target and an observed model', async () => {
  const h = harness(()=>({...target, model:'observed', effort:'medium', unrelated:'private'}))
  assert.deepEqual(await h.load(), [{...member, state:'permission', target, model:'observed', effort:'medium'}])
})

test('a new home is distinct from the group, including during onboarding and replacement', async () => {
  let bot = { id: 'member', folderWorkspaceId: 'home', chatSessionId: null }
  let replace = false
  const read = homePresence({
    bots: { list: () => bot ? [bot] : [] }, workspace: id => 'folder:' + id,
    seats: { seatOf: id => id === 'own' ? seat.id : 'other' },
    driver: { seats: () => [{ ...seat, state: 'starting' }] },
    tabs: { memberPane: async here => {
      assert.equal(here, 'folder:home')
      if (replace) bot = { ...bot, chatSessionId: 'fresh' }
      return { ...target, worktreeId: here }
    } }
  })
  assert.equal(await read('unknown'), null)
  assert.deepEqual(await read('member'), { botId:'member', state:'unstarted' })
  bot.chatSessionId = 'own'
  assert.deepEqual(await read('member'), { botId:'member', sessionId:'own', state:'starting', target:{ ...target, worktreeId:'folder:home' } })
  replace = true
  assert.equal(await read('member'), null)
  bot = null
  assert.equal(await read('member'), null)
})
test('a retained binding is not an active terminal, even on an error', async () => {
  assert.deepEqual(await harness(()=>null).load(), [{...member, state:'offline'}])
  assert.deepEqual(await harness(()=>{throw Error('lost')}).load(), [{...member, state:'unavailable'}])
  assert.deepEqual(await harness(()=>target, {...seat,hookState:'ended'}).load(), [{...member, state:'offline'}])
})
test('a moved session or removed recipient never yields its former terminal', async () => {
  const moved = harness(()=>{moved.move();return target})
  assert.deepEqual(await moved.load(), [{...member,state:'offline'}])
  const removed = harness(()=>{removed.group.members=[];return target})
  assert.deepEqual(await removed.load(), [])
})
