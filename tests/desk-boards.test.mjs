import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, writeFileSync, rmSync, mkdirSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { boardCommand } from '../core/agent/cli.mjs'
import { attachBoards, boardWindow, openBoards } from '../core/board/service.mjs'

function sandbox(t) {
  const base=mkdtempSync(join(tmpdir(),'mur-board-'))
  const root=join(base,'project')
  mkdirSync(root)
  const file=join(base,'state','boards.json')
  const counts={created:0,asked:[],sent:[]}
  const shell=join(base,'shell')
  writeFileSync(shell,'#!/bin/sh\nprintf "__murcott_answer__found__murcott_answer__"\n',{mode:0o700})
  writeFileSync(join(base,'codex'),'#!/bin/sh\nexit 1\n',{mode:0o700})
  const handles=[{label:'unrelated',address:'t1',created:1}]
  const backend={
    async list(){return handles},
    async inspect(h){assert.notEqual(h.address,'t1');return {alive:true,idle:true}},
    async create(opts){counts.created++;counts.argv=opts.argv;const h={label:opts.label,address:'t2',created:2};handles.push(h);return h},
    async read(h){assert.equal(h.address,'t2');return {text:'captured',complete:true}},
    async send(h,text){assert.equal(h.address,'t2');counts.sent.push(text)}
  }
  const options={file,env:{HOME:base,SHELL:shell},backend,places:()=>[{id:'one',root},{id:'other',connectionId:'remote',root:'/tmp'}],
    confirm:async detail=>{counts.asked.push(detail);return counts.allow===true}}
  let boards
  t.after(()=>{boards?.close();rmSync(base,{recursive:true,force:true})})
  return {file,root,counts,options,open(){boards?.close();boards=openBoards(options);return q=>boards.run(q)}}
}
const ref=(snap,i=0)=>({board:snap.board.id,card:snap.cards[i].id,at:snap.cards[i].updatedAt})
test('the window receives the matching snapshot for each queued board action', async t=>{
  const {file,root}=sandbox(t)
  const host=new EventEmitter(), child=new EventEmitter()
  host.connected=child.connected=true
  const relay=to=>message=>queueMicrotask(()=>to.emit('message', structuredClone(message)))
  child.send=relay(host)
  host.send=relay(child)
  const run=boardWindow(child,async()=>false,()=>{})
  const close=attachBoards({peer:host, file, env:{HOME:root}, places:()=>[], backend:null})
  const timeout=setTimeout(()=>child.emit('exit'),3000)
  t.after(()=>{clearTimeout(timeout);close()})
  const [empty,next]=await Promise.all([run({action:'list'}),run({action:'new',name:'First'})])
  assert.equal(empty.boards.length,0)
  assert.equal(next.board.name,'First')
  await assert.rejects(run({action:'new',name:''}), /Missing/)
  assert.equal((await run({action:'list'})).boards.length,1)
})
test('boards are local, ordered, manual, survive restart and reject stale edits', async t=>{
  const s=sandbox(t)
  const run=s.open()
  assert.equal((await run({action:'list'})).boards.length,0)
  await assert.rejects(run({action:'new',name:'remote',project:'other'}))
  const created=await run({action:'new',name:'Board',agent:'codex',project:'one'})
  assert.equal(created.board.parallel,0)
  assert.equal(created.projects.length,1)
  const board=created.board.id
  const first=await run({action:'add',board,title:'one',body:'notes'})
  await run({action:'add',board,title:'two'})
  await wait(8)
  const ordered=await run({action:'move',...ref(first),column:'todo',index:1})
  assert.deepEqual(ordered.cards.map(c=>c.title),['two','one'])
  await assert.rejects(run({action:'remove',...ref(first)}),/changed/)
  const edited=await run({action:'edit',...ref(ordered),title:'revised',column:'review'})
  assert.equal(edited.cards.find(c=>c.title==='revised').column,'review')
  await assert.rejects(run({action:'delete',board}),/cards first/)
  const next=s.open()
  const again=await next({action:'list'})
  assert.deepEqual(again.cards,edited.cards)
  for(const c of again.cards) await next({action:'remove',board,card:c.id,at:c.updatedAt})
  assert.deepEqual((await next({action:'delete',board})).boards,[])
  assert.equal(s.counts.created,0)
  assert.deepEqual(s.counts.asked,[])
  assert.deepEqual(readdirSync(s.root),[])
})
test('no launch before confirmation and no neighboring titles, CLI instructions or unrelated terminals', async t=>{
  const s=sandbox(t)
  const run=s.open()
  const {board:{id:board}}=await run({action:'new',name:'Board',agent:'codex',project:'one'})
  const first=await run({action:'add',board,title:'one',body:'notes'})
  await run({action:'add',board,title:'unrelated'})
  const moved=await run({action:'move',...ref(first),column:'doing'})
  assert.equal(moved.cards.find(c=>c.title==='one').column,'doing')
  assert.deepEqual(s.counts.asked,[])
  assert.equal(s.counts.created,0)
  const reset=await run({action:'move',...ref(moved,moved.cards.findIndex(c=>c.title==='one')),column:'todo',index:0})
  const denied=await run({action:'run',...ref(reset)})
  assert.equal(denied.problem,'Cancelled')
  assert.equal(s.counts.created,0)
  assert.equal(s.counts.asked[0].text,'one\n\nnotes')
  assert.equal(denied.cards[0].column,'todo')
  s.counts.allow=true
  const started=await run({action:'run',...ref(denied)})
  const row=ref(started,started.cards.findIndex(c=>c.title==='one'))
  assert.equal(s.counts.created,1)
  assert.ok(s.counts.argv.includes('-ilc'))
  assert.equal(s.counts.argv.at(-1),'one\n\nnotes')
  await assert.rejects(run({action:'run',...row}),/already exists/)
  assert.equal((await run({action:'screen',...row})).text,'captured')
  await run({action:'send',...row,text:'a new note'})
  assert.deepEqual(s.counts.sent,['a new note'])
  assert.equal(s.counts.asked.length,3)
})
for (const agent of ['claude','codex']) test(`the ${agent} terminal fits the core name limit and reconnects by its full label`,async t=>{
  const s=sandbox(t)
  const create=s.options.backend.create
  let options
  s.options.backend.create=opts=>{options=opts;return create(opts)}
  s.counts.allow=true
  const run=s.open()
  const {board:{id:board}}=await run({action:'new',name:'Board',agent,project:'one'})
  const pending=await run({action:'add',board,title:'Check'})
  const started=await run({action:'run',...ref(pending)})
  assert.match(options.name,/^[a-z0-9][a-z0-9_.-]{0,31}$/)
  assert.match(options.label,new RegExp('^murboard-'+agent+'-[a-f0-9]{32}$'))
  const fresh=s.open()
  const loaded=await fresh({action:'list'})
  assert.equal(loaded.cards[0].chat.paneId,started.cards[0].chat.paneId)
  assert.equal((await fresh({action:'screen',...ref(loaded)})).text,'captured')
  assert.equal(s.counts.created,1)
})
test('a project keeps its own goal, coordinator and check notes without sending them to a CLI',async t=>{
  const s=sandbox(t)
  let run=s.open()
  const {board:{id:board}}=await run({action:'new',name:'Own',agent:'codex',project:'one',goal:'Check the UI',lead:'Coordinator'})
  const first=await run({action:'add',board,title:'Test',body:'A',agent:'claude'})
  assert.equal(first.board.goal,'Check the UI')
  assert.equal(first.board.lead,'Coordinator')
  const edited=await run({action:'edit',...ref(first),title:'Test',body:'A',agent:'claude',evidence:'Independent check, issue remains',column:'doing'})
  assert.equal(edited.cards[0].column,'doing')
  assert.equal(edited.cards[0].agent,'claude')
  assert.equal(s.counts.asked.length,0)
  const another=await run({action:'new',name:'Other'})
  assert.equal(another.board.goal,undefined)
  assert.equal(another.board.lead,undefined)
  assert.deepEqual(another.cards,[])
  await assert.rejects(run({action:'edit',...ref(edited),board:another.board.id,title:'bad'}), /changed/)
  await assert.rejects(run({action:'rename',board,name:'Own',goal:35}), /goal/)
  run=s.open()
  const reopened=await run({action:'list',board})
  assert.equal(reopened.board.goal,'Check the UI')
  assert.equal(reopened.cards[0].evidence,'Independent check, issue remains')
  const clear=await run({action:'rename',board,name:'Own',goal:'',lead:'',project:'one',agent:'codex'})
  assert.equal(clear.board.goal,undefined)
  assert.equal(clear.board.lead,undefined)
  s.counts.allow=true
  await run({action:'run',...ref(reopened)})
  assert.equal(s.counts.asked.at(-1).text,'Test\n\nA')
  assert.equal(s.counts.argv.at(-1),'Test\n\nA')
})

test('local results keep earlier versions, never move a card and cannot be sent as a task',async t=>{
  const s=sandbox(t)
  let run=s.open()
  const {board:{id:board}}=await run({action:'new',name:'Project',agent:'codex',project:'one'})
  const original=await run({action:'add',board,title:'Review',body:'Task only'})
  const save=(snap,text)=>run({action:'saveResult',...ref(snap),text})
  const other=await run({action:'new',name:'Different'})
  await assert.rejects(run({action:'saveResult',...ref(original),board:other.board.id,text:'x'}),/changed/)
  await assert.rejects(save(original,' '),/result/)
  await assert.rejects(save(original,'x'.repeat(100001)),/result/)
  const one=await save(original,'# First')
  await assert.rejects(save(original,'Stale'),/changed/)
  const duplicate=await save(one,'# First')
  const two=await save(duplicate,'# Second')
  assert.equal(two.cards[0].column,'todo')
  assert.equal(s.counts.asked.length,0)
  assert.equal(s.counts.created,0)
  run=s.open()
  const fresh=await run({action:'list',board})
  assert.deepEqual(fresh.cards[0].results.map(v=>v.text),['# First','# Second'])
  assert.deepEqual((await run({action:'list',board:other.board.id})).cards,[])
  s.counts.allow=true
  await run({action:'run',...ref(fresh)})
  assert.equal(s.counts.argv.at(-1),'Review\n\nTask only')
})

test('unreadable persisted boards are never treated as a blank board',t=>{
  const s=sandbox(t)
  mkdirSync(join(s.file,'..'))
  writeFileSync(s.file,'{broken')
  assert.throws(s.open,SyntaxError)
  assert.equal(readFileSync(s.file,'utf8'),'{broken')
})

test('opening a local board with a custom remote never probes forge account files', async t=>{
  const s=sandbox(t)
  mkdirSync(join(s.root,'.git'))
  writeFileSync(join(s.root,'.git','config'),'[remote "origin"]\n url = https://code.example.invalid/org/work.git\n')
  const probes=[]
  const read=fs.readFileSync
  t.mock.method(fs,'readFileSync',function(file,...args) {
    if (/(?:hosts|config|tea)\.yml$/.test(String(file))) {
      probes.push(String(file))
      throw Error('No account file is available')
    }
    return read(file,...args)
  })
  const run=s.open()
  await run({action:'new',name:'Local',project:'one'})
  const view=await run({action:'list'})
  assert.equal(view.board.name,'Local')
  assert.equal(view.board.issueRemote,undefined)
  assert.deepEqual(probes,[])
  assert.equal(s.counts.created,0)
})

test('a login function receives only the approved argument in the chosen directory', async t=>{
  const {root}=sandbox(t)
  const dir=join(root,'a project')
  mkdirSync(dir)
  const env={HOME:root,ZDOTDIR:root,PATH:'/usr/bin:/bin',SHELL:'/bin/bash'}
  writeFileSync(join(root,'.bashrc'), 'codex() { printf "%s\\n" "$PWD" "$#" "$1" "$2"; }\n')
  // A local wrapper supplies the interactive login profile on platforms whose
  // system profile overrides HOME. Never fall back to an installed provider.
  const shell=join(root,'test-bash')
  writeFileSync(shell, '#!/bin/sh\n[ "$1" = -ilc ] || exit 2\nshift\nexec /bin/bash --noprofile --rcfile "$HOME/.bashrc" -ic "$@"\n',{mode:0o700})
  env.SHELL=shell
  const text='--flag "$(echo injected)"\nsecond line'
  const {argv}=await boardCommand('codex',dir,text,env)
  const child=spawnSync(argv[0],argv.slice(1),{encoding:'utf8',env})
  assert.equal(child.status,0,child.stderr)
  assert.equal(child.stdout,dir+'\n2\n--\n'+text+'\n')
})

test('a late confirmation after the board timeout cannot launch a terminal', async t=>{
  const s=sandbox(t)
  const host=new EventEmitter(), child=new EventEmitter()
  host.connected=child.connected=true
  child.send=m=>queueMicrotask(()=>host.emit('message',m))
  host.send=m=>queueMicrotask(()=>child.emit('message',m))
  const open=Promise.withResolvers(), answer=Promise.withResolvers()
  const run=boardWindow(child,async()=>{open.resolve();return answer.promise},()=>{})
  const close=attachBoards({peer:host,...s.options})
  t.after(close)
  const {board:{id:board}}=await run({action:'new',name:'Test',agent:'codex',project:'one'})
  const view=await run({action:'add',board,title:'Never start'})
  t.mock.timers.enable({apis:['setTimeout']})
  const pending=run({action:'run',...ref(view)})
  await open.promise
  t.mock.timers.tick(90000)
  answer.resolve(true)
  assert.equal((await pending).problem,'Cancelled')
  assert.equal(s.counts.created,0)
})
