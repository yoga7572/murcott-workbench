import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { boot,call,ASK,DONE } from './app-fixture.mjs'

const sample=n=>JSON.parse(readFileSync(new URL('./ui-v1/'+n+'.json',import.meta.url),'utf8'))
const shape=o=>Object.keys(o).sort()
const task=(ui,id='T1')=>ui.post('/ui/tasks',{id,title:'入口無聲失敗',text:ASK,acceptance:DONE})

test('sign in once, then read state and task in the frozen shape',async t=>{
  const {app,ui}=await boot(t)
  assert.match(ui.login.headers['set-cookie'][0],/HttpOnly; SameSite=Strict/)
  const again=await call(app.origin,'POST','/ui/login',{body:{code:app.url.split('#code=')[1]}})
  assert.equal(again.status,401);assert.equal(again.json.code,'bad_code')
  await task(ui)
  const state=await ui.get('/ui/state'), want=sample('state')
  assert.deepEqual(shape(state),shape(want))
  assert.deepEqual(shape(state.seats[0]),shape(want.seats[0]));assert.deepEqual(shape(state.tasks[0]),shape(want.tasks[0]))
  assert.deepEqual(state.tasks,[{id:'T1',title:'入口無聲失敗',stage:'待派工',needsMe:false}])
  const v=await ui.get('/ui/tasks/T1'), like=sample('task')
  assert.deepEqual(shape(v),shape(like));assert.deepEqual(v.task,{id:'T1',title:'入口無聲失敗',acceptance:DONE})
  assert.deepEqual(v.cards.map(c=>[c.type,c.by,c.text]),[['message','owner',ASK],['rule','owner',DONE]])
  for(const c of v.cards) assert.deepEqual(shape(c),shape(like.cards.find(x=>x.type===c.type)))
  assert.match(v.cards[0].at,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d[+-]\d\d:\d\d$/)
})
