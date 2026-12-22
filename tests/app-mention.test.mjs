import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { projectTask } from '../core/ui/cards.mjs'
import { boot,cardOf,deliver,looked,until,ASK,DONE } from './app-fixture.mjs'

// Naming a seat: one request keeps the words and starts the work, and never pushes a round aside.
const make=x=>x.ui.post('/ui/tasks',{id:'T1',title:'t',text:ASK,acceptance:DONE})
const name=(x,id,more={})=>x.ui.post('/ui/tasks/T1/dispatch',{id,seat:'claude',role:'dev',start:true,...more})
const task=x=>x.ui.get('/ui/tasks/T1')
const at=async(x,seat)=>(await task(x)).composer.at.find(m=>m.seat===seat)
const judge=(x,cand,verdict,judged=null)=>x.ui.post('/ui/tasks/T1/judge',{id:'j-'+cand.slice(0,8)+verdict,cand,verdict,text:'because',seen:[],judged})
const packetIn=term=>readFileSync(JSON.parse(/Task packet: ("[^"]+")/.exec(term.typed[0])[1]),'utf8')
async function handed(x,id) {
  const term=x.backend.terminals.at(-1);term.status='idle'
  await until(async()=>(await cardOf(x,id)).stage==='sent');return term
}
const addressed=packet=>packet.slice(packet.indexOf('Addressed message:'))

test('the words of a named seat are kept with the dispatch and reach that seat in its packet',async t=>{
  const x=await boot(t);await make(x)
  await assert.rejects(name(x,'d9',{text:'  '}),{code:'bad_request'});await assert.rejects(name(x,'d9',{text:7}),{code:'bad_request'})
  assert.equal(await cardOf(x,'d9'),undefined)
  const first=await name(x,'d1',{text:'Start with the symlink'}), words=await cardOf(x,'d1.say')
  assert.equal(first.dispatch,'d1')
  assert.deepEqual([words.text,words.to,words.mode,words.dispatch,words.delivery],['Start with the symlink','claude','main','d1','queued'])
  const term=await handed(x,'d1');assert.equal((await cardOf(x,'d1.say')).delivery,'sent')
  const packet=packetIn(term);assert.ok(packet.includes(ASK),'the request that opened the task stays in it')
  assert.ok(addressed(packet).includes('Start with the symlink'))
  // The same request again changes nothing; the same id with other words is another request.
  assert.deepEqual(await name(x,'d1',{text:'Start with the symlink'}),first)
  await looked(x);assert.equal(x.backend.terminals.length,1);assert.equal(term.typed.length,1)
  assert.equal((await task(x)).cards.filter(c=>c.type==='message').length,2)
})
test('a later round gets the words it was started with, not those of the first',async t=>{
  const x=await boot(t);await make(x);const {cand}=await deliver(x,'d1','x\n')
  await judge(x,cand,'FAIL');assert.deepEqual([(await at(x,'codex')).does,(await at(x,'codex')).gen],['dev',2])
  await name(x,'d2',{seat:'codex',text:'Second try, all four places'})
  const said=addressed(packetIn(await handed(x,'d2')))
  assert.ok(said.includes('Second try, all four places'));assert.ok(!said.split('\n\n')[0].includes(ASK))
})
test('a reviewer asked by name reads the words, while the words stay out of the terminal of the author',async t=>{
  const x=await boot(t);await make(x);const {cand,term}=await deliver(x,'d1','x\n'), typed=term.typed.length
  assert.deepEqual(await at(x,'codex'),{seat:'codex',does:'review',gen:1,target:cand,by:'claude',why:null})
  await name(x,'r1',{seat:'codex',role:'review',target:cand,text:'Look at the Windows path'})
  assert.ok(addressed(packetIn(await handed(x,'r1'))).includes('Look at the Windows path'))
  await looked(x);assert.equal(term.typed.length,typed)
  assert.equal((await at(x,'codex')).does,'say','a review at work is spoken to, not started again')
})
test('a round at work, or one that waits for a verdict, is not pushed aside',async t=>{
  const x=await boot(t);await make(x)
  assert.deepEqual((await task(x)).composer.at.map(m=>m.does),['dev','dev','dev'])
  await name(x,'d1');await handed(x,'d1')
  assert.deepEqual((await task(x)).composer.at.map(m=>[m.seat,m.does,m.why]),[['claude','say',null],['claude2',null,'in_progress'],['codex',null,'in_progress']])
  for(const seat of ['claude','codex']) await assert.rejects(name(x,'n-'+seat,{seat,text:'me too'}),{code:'in_progress'})
  const {cards}=await task(x);assert.equal(cards.filter(c=>c.type==='dispatch').length,1)
  assert.equal(cards.some(c=>c.text==='me too'),false,'nothing is kept of a refused request');assert.equal(x.backend.terminals.length,1)
})
test('changes without a verdict are judged first; after it the next round starts',async t=>{
  const x=await boot(t);await make(x);const {cand,term}=await deliver(x,'d1','x\n')
  assert.deepEqual((await task(x)).composer.at.map(m=>[m.does,m.why]),[['say',null],[null,'same_vendor'],['review',null]])
  await assert.rejects(name(x,'d2',{seat:'codex'}),{code:'undecided'})
  term.alive=false;await until(async()=>(await at(x,'claude')).why==='gone')
  await judge(x,cand,'FAIL');await name(x,'d2',{seat:'codex'});assert.equal((await cardOf(x,'d2')).gen,2)
})
test('a round whose program is gone or never started holds nobody up',async t=>{
  const x=await boot(t);await make(x);await name(x,'d1');const term=await handed(x,'d1')
  term.alive=false;await until(async()=>(await at(x,'codex')).does==='dev')
  await name(x,'d2',{seat:'codex'});assert.equal((await cardOf(x,'d1')).stage,'replaced')
})
test('the acceptance criteria and a verdict say whether a device signed them, and which one',()=>{
  const event=(command,unsigned)=>({seq:1,actor:'own',unsigned,obsolete:false,command:{id:command.kind+unsigned,task:'T',...command}})
  const rule=(unsigned,sig)=>event({kind:'rule',rev:1,text:'y',...(sig ? {sig} : {})},unsigned)
  const x={at:()=>null,to:()=>null,delivery:()=>null}
  const cards=projectTask({viewer:'own',owner:'own',history:[rule(true,null),rule(false,{device:'laptop',value:'s'}),rule(undefined)],lines:[],n2:{flags:[]}},x).cards
  assert.deepEqual(cards.map(c=>[c.unsigned,c.device]),[[true,null],[false,'laptop'],[null,null]])
})
