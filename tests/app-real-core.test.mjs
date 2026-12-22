import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { open } from '../core/terminal/herdr.mjs'
import { boot,project,ASK,DONE } from './app-fixture.mjs'

// A program that behaves like a CLI: asks for trust, reports idle, reads the
// packet named on its input line, commits, delivers and stays open.
const PROGRAM=`
const fs=require('node:fs'),{execFileSync:run}=require('node:child_process');
const [trust,cwd]=[process.argv[2],process.cwd()],osc=s=>process.stdout.write('\\x1b]7501;state='+s+'\\x1b\\\\');
const git=(...a)=>run('git',['-c','user.name=F','-c','user.email=f@example.invalid','-C',cwd,...a],{encoding:'utf8'});
setTimeout(()=>process.exit(9),90000);
osc('blocked:kind=permission:id=startup');console.log('Do you trust this folder?');
const ask=setInterval(()=>{if(fs.existsSync(trust)){clearInterval(ask);osc('clear:id=startup');osc('idle')}},50);
let text='';process.stdin.setEncoding('utf8');process.stdin.on('data',s=>{
  text+=s;const m=/Task packet: ("[^"]+")[\\s\\S]*[\\r\\n]/.exec(text);if(!m)return;text='';osc('working');
  setTimeout(()=>{
    const packet=fs.readFileSync(JSON.parse(m[1]),'utf8');
    if(run('murcott',['packet'],{encoding:'utf8'})!==packet)throw Error('packet differs');
    fs.appendFileSync('entry.mjs','round\\n');git('add','-A');git('commit','-qm','work');
    run('murcott',['candidate','synthetic change']);
    run('murcott',['receipt','--done'],{input:'tests 4 pass 4 fail 0\\n'});
    console.log('delivered');osc('done');
  },300)});`

const socket=process.env.MURCOTT_REAL_CORE_SOCKET
test('opt-in: one whole round over HTTP on a disposable Core',{skip:!socket,timeout:120000},async t=>{
  const p=project(t,{terminal:{backend:'herdr',socket}}), prog=join(p.root,'seat.cjs'), trust=join(p.root,'trusted')
  const real=open({socket});assert.deepEqual(await real.list(),[],'the Core must be empty')
  writeFileSync(prog,PROGRAM)
  const config=join(p.data,'app.json'), c=JSON.parse((await import('node:fs')).readFileSync(config,'utf8'))
  for(const s of c.seats) s.command=[process.execPath,prog,trust]
  writeFileSync(config,JSON.stringify(c))
  const {ui}=await boot(t,{project:p,backend:real})
  t.after(async()=>{for(const h of await real.list()) await real.close(h).catch(()=>{})})
  const log=(...a)=>console.log(...a), card=async id=>(await ui.get('/ui/tasks/T1')).cards.find(c=>c.id===id)
  const until=async(id,f)=>{for(let i=0;i<200;i++) {const c=await card(id);if(f(c)) return c;await sleep(100)} assert.fail(JSON.stringify(await card(id)))}
  const show=c=>log('  '+c.id,c.stage,'fault='+c.fault,'actions='+JSON.stringify(c.actions))

  log('POST /ui/tasks',JSON.stringify(await ui.post('/ui/tasks',{id:'T1',title:'entry',text:ASK,acceptance:DONE})))
  for(const [n,verdict] of [[1,'FAIL'],[2,'PASS']]) {
    const id='d'+n
    log('POST /ui/tasks/T1/dispatch',JSON.stringify(await ui.post('/ui/tasks/T1/dispatch',{id,seat:'claude',role:'dev'})));show(await card(id))
    log('POST /ui/dispatch/'+id+'/open',JSON.stringify(await ui.post('/ui/dispatch/'+id+'/open',{id:id+'o'})))
    if(n===1) {
      show(await until(id,c=>c.fault==='awaiting_answer'))
      await assert.rejects(ui.post('/ui/dispatch/'+id+'/send',{id:'early'}),{code:'not_idle'});log('  send refused: not_idle')
      writeFileSync(trust,'')
    }
    show(await until(id,c=>c.actions.includes('send')))
    log('POST /ui/dispatch/'+id+'/send',JSON.stringify(await ui.post('/ui/dispatch/'+id+'/send',{id:id+'s'})))
    show(await until(id,c=>c.stage==='received'))
    const k=(await ui.get('/ui/tasks/T1')).cards.findLast(c=>c.type==='candidate')
    log('  candidate',k.cand.slice(0,8),'files='+k.files,'+'+k.adds,'-'+k.dels,'dirty='+k.dirty,JSON.stringify(k.receipt),JSON.stringify(k.actions))
    const d=await ui.get('/ui/tasks/T1/diff?cand='+k.cand)
    log('GET diff',d.files.map(f=>f.status+' '+f.path+' '+f.hunks[0].header).join());assert.equal(k.adds,n)
    const screen=await ui.get('/ui/tasks/T1/terminal?dispatch='+id);assert.equal(screen.state,'live')
    log('GET terminal',screen.state,JSON.stringify(screen.lines.at(-1)))
    if(n===1) await ui.post('/ui/tasks/T1/counter',{id:'x1',cand:k.cand,text:'still wrong',path:'entry.mjs',line:4})
    const judged=await ui.post('/ui/tasks/T1/judge',{id:'j'+n,cand:k.cand,verdict,text:n===1?'again':'',seen:n===1?['x1']:[],judged:null})
    log('POST /ui/tasks/T1/judge',verdict,JSON.stringify(judged),JSON.stringify((await ui.get('/ui/state')).tasks[0]))
  }
  assert.equal((await ui.get('/ui/state')).tasks[0].stage,'accepted');assert.ok(existsSync(trust))
})
