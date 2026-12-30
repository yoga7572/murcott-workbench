import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, realpathSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { fixture as catalog } from './bots-fixtures/catalog.mjs'
import { fixture as terminal } from './seat-fixtures/driver.mjs'
import * as lib from '../core/rooms/lib/rooms-lib.generated.mjs'
import { createRoomService } from '../core/rooms/service.mjs'
import { createRoomSeats } from '../core/rooms/seats.mjs'
import { registerRoomRpc } from '../core/rooms/rpc.mjs'

async function setup(t, agents = ['claude', 'codex']) {
  const clean = [], scope = {after: fn => clean.unshift(fn)}
  t.after(async () => { for (const fn of clean) await fn() })
  const c = catalog(scope), root = realpathSync(c.dir), bots = c.open()
  const project = join(root, "owner's project"), other = join(root, 'Other')
  mkdirSync(project); mkdirSync(other)
  const source = {home:root, places:() => [{id:'one',root:project,repoId:'one',name:'Project'},
    {id:'other',root:other,repoId:'other',name:'Other'}], rulings:() => []}
  const members = agents.map((agent,i) => bots.create({name:['Aster','Birch'][i], agent}))
  let rooms, bridge, methods
  const f = terminal(scope,true,{},row=>rooms?.beforePaste(row)), opens=[], trust=new Set()
  async function start() {
    bridge = createRoomSeats({db:join(root,'seats.sqlite'),driver:f.d,roster:bots.roster,
      placeOf:id=>rooms.list().find(g=>g.id===id)?.folderWorkspaceId,clock:c.deps.clock,
      openSeat(spec) {
        spec.project?.guard()
        const id='member-'+(opens.length+1)
        opens.push({...spec,id}); f.add(id)
        if (trust.has(spec.agent)) Object.assign(f.states.get(id),{idle:false,status:'blocked'})
        else f.put('SessionStart',{session_id:'provider-'+id,cwd:project},id)
        return id
      }})
    rooms=createRoomService({lib,db:join(root,'rooms.sqlite'),homes:bots.homes,roster:bots.roster,
      seats:bridge,projectSource:source,emit:()=>{},clock:c.deps.clock,ids:c.deps.ids})
    methods=new Map(); registerRoomRpc({method:(name,fn)=>methods.set(name,fn)},rooms)
    await rooms.ready
  }
  async function stop(){await rooms.close();await bridge.close()}
  scope.after(stop); await start()
  const call=(method,args,kind='desktop')=>methods.get('bots.groups.'+method)(args,{caller:{kind}})
  const {group}=await call('create',{name:'Mixed room',botIds:members.map(m=>m.id)})
  const groupId=group.id
  const view=kind=>call('project',{groupId,choices:true},kind)
  const set=(key,kind='desktop',revision=1)=>call('setProject',{groupId,key,revision,rulings:false},kind)
  const send=(text,extra={},kind='desktop')=>call('send',{groupId,revision:2,messageId:randomUUID(),text,...extra},kind)
  const read=async(extra={})=>(await call('read',{groupId,...extra})).messages
  const tick=async()=>{await f.tick();await bridge.replay()}
  function answer(id,text,pid){
    const row=f.rows(id).find(r=>r.status==='sent'); assert.ok(row)
    f.put('UserPromptSubmit',{session_id:'provider-'+id,prompt_id:pid,prompt:row.body,cwd:project},id)
    f.put('Stop',{session_id:'provider-'+id,prompt_id:pid,last_assistant_message:text,cwd:project},id)
    Object.assign(f.states.get(id),{idle:true,status:'idle'})
  }
  return {f,opens,trust,members,group,project,other,call,view,set,send,read,tick,answer,
    async restart(){await stop();f.restart();await start()}}
}
test('empty mixed room exposes registered local choices',async t=>{
  const h=await setup(t),v=await h.view()
  assert.equal(v.editable,true);assert.deepEqual(v.choices.map(c=>c.path),[h.project,h.other])
  assert.deepEqual(v.members,['Aster','Birch'])
})
test('direct link by confirmed key succeeds; remote, stale and unsupported are refused',async t=>{
  const h=await setup(t)
  const {group:c}=await h.call('create',{name:'Control',botIds:[h.members[0].id]})
  const {choices}=await h.call('project',{groupId:c.id,choices:true})
  const key=choices[0].key
  await assert.rejects(h.view('paired-device'),{code:'forbidden'})
  await assert.rejects(h.set(key,'paired-device'),{code:'forbidden'})
  await assert.rejects(h.set(key,'desktop',0),{code:'roomProjectLocked'})
  assert.equal((await h.set(key)).linked.path,h.project)
  await assert.rejects(h.send('remote',{},'paired-device'),{code:'forbidden'})
  const x=await setup(t,['claude','gemini'])
  assert.equal((await x.view()).editable,false)
  const {group:xc}=await x.call('create',{name:'Control',botIds:[x.members[0].id]})
  const v=await x.call('project',{groupId:xc.id,choices:true})
  await assert.rejects(x.set(v.choices[0].key),{code:'roomProjectMembers'})
})
test('room-to-seat bridge preserves independent sessions and exact project through restart/discussion',async t=>{
  const h=await setup(t),key=(await h.view()).choices[0].key
  await h.set(key);h.trust.add('codex')
  const messageId=randomUUID(),{message}=await h.send('@Aster @Birch first',{messageId})
  assert.deepEqual(h.opens.map(s=>[s.agent,s.project.root,s.project.key,s.after]),[['claude',h.project,key,null],['codex',h.project,key,null]])
  assert.equal(new Set(message.turns.map(t=>t.sessionId)).size,2)
  await h.tick();assert.deepEqual(h.f.sent.map(r=>r.seat),['member-1'])
  h.answer('member-1','Claude first','same');await h.tick()
  h.f.elapse(1000000);await h.tick();assert.equal(h.f.rows('member-2')[0].status,'queued')
  Object.assign(h.f.states.get('member-2'),{idle:true,status:'idle'})
  h.f.put('SessionStart',{session_id:'provider-member-2',cwd:h.project},'member-2')
  await h.tick();h.answer('member-2','Codex first','same');await h.tick()
  assert.deepEqual((await h.read())[0].turns.map(t=>[t.agent,t.reply]),[['claude','Claude first'],['codex','Codex first']])
  await h.restart();await h.send('@Aster @Birch first',{messageId});await h.tick()
  assert.equal(h.f.sent.length,2);assert.equal(h.opens.length,2)
  await h.send('@Aster @Birch continue');await h.tick()
  h.answer('member-2','continued B','next');h.answer('member-1','continued A','next');await h.tick()
  const {threadId}=await h.call('newThread',{groupId:h.group.id})
  h.trust.clear();const thread=await h.send('@Aster @Birch thread',{threadId});await h.tick()
  assert.deepEqual(h.opens.slice(2).map(s=>[s.agent,s.project.root,s.after]),[['claude',h.project,null],['codex',h.project,null]])
  assert.equal(new Set([...message.turns,...thread.message.turns].map(t=>t.sessionId)).size,4)
  h.answer('member-4','thread Codex','thread');h.answer('member-3','thread Claude','thread');await h.tick()
  assert.deepEqual((await h.read({threadId}))[0].turns.map(t=>t.reply),['thread Claude','thread Codex'])
  assert.equal((await h.read()).length,2)
  h.f.states.get('member-2').alive=false;await h.tick();await h.send('@Birch reopening');await h.tick()
  assert.deepEqual([h.opens.at(-1).agent,h.opens.at(-1).project.root,h.opens.at(-1).after],['codex',h.project,'member-2'])
  assert.deepEqual(h.f.sent.map(s=>s.seat),['member-1','member-2','member-1','member-2','member-3','member-4','member-5'])
})
test('both queued recipients refuse replaced directory before paste',async t=>{
  const h=await setup(t),key=(await h.view()).choices[0].key
  await h.set(key);h.trust.add('claude');h.trust.add('codex')
  await h.send('@Aster @Birch confidential');await h.tick()
  renameSync(h.project,h.project+' old');mkdirSync(h.project)
  for(const {id} of h.opens){
    Object.assign(h.f.states.get(id),{idle:true,status:'idle'})
    h.f.put('SessionStart',{session_id:'provider-'+id,cwd:h.project},id)
  }
  await h.tick();assert.deepEqual(h.f.sent,[])
  assert.deepEqual((await h.read())[0].turns.map(t=>t.failure.code),['roomProjectChanged','roomProjectChanged'])
  await assert.rejects(h.send('no'),{code:'roomProjectChanged'})
})

// The production roomSeatOpener -> tab book -> openAgents -> seat driver -> room
// receipt chain. Only the machine boundary is replaced: terminal inspection,
// terminal paste, and which files the foreground process has open. The files
// themselves are real JSONL with the native Codex event schema.
import { appendFileSync, writeFileSync, symlinkSync } from 'node:fs'
import { openAgents } from '../core/agent/service.mjs'
import { openTabBook } from '../core/pane/tabs.mjs'
import { roomSeatOpener } from '../core/rooms/seats.mjs'
import { observeCodexRoom } from '../core/agent/codex-room.mjs'

async function nativeHost(t) {
  const clean=[],scope={after:fn=>clean.unshift(fn)}
  t.after(async()=>{for(const fn of clean)await fn()})
  const c=catalog(scope),root=realpathSync(c.dir),bots=c.open()
  const project=join(root,"owner's selected project"),home=join(root,'native-codex')
  const day=join(home,'sessions','2026','12','30')
  mkdirSync(project);mkdirSync(day,{recursive:true})
  const members=[bots.create({name:'Aster',agent:'claude'}),bots.create({name:'Birch',agent:'codex',permissionMode:'ask'})]
  let agents,tabs,bridge,rooms,methods,seq=0,hookSeq=0
  const terms=new Map(),pastes=[],launches=[],files=new Map()
  const terminal={
    async inspect(h){
      const v=terms.get(h.address+'@'+h.created)
      if(!v?.alive)return {alive:false}
      return {alive:true,pid:v.pid,foreground:{pid:v.pid,name:v.agent,argv:[v.agent],cwd:v.cwd},
        idle:['idle','done'].includes(v.status),status:v.status,turn:v.turn}
    },
    async send(h,body,{turnOver}){
      const v=terms.get(h.address+'@'+h.created)
      assert.equal(v.alive,true);assert.ok(['idle','done'].includes(v.status))
      assert.equal(turnOver,v.agent==='claude')
      pastes.push({agent:v.agent,seat:h.label,body});v.status='working'
      return {turn:++v.turn,started:true}
    },
    async interrupt(){return {outcome:'stopped'}}
  }
  const terminals={
    async create(spec){
      const handle='t'+(++seq)+'@'+(1000+seq),agent=spec.argv[0].endsWith('/codex')?'codex':'claude'
      const v={handle,labels:spec.labels,cwd:spec.cwd,agent,pid:100+seq,status:agent==='codex'?'blocked':'idle',turn:0,alive:true}
      terms.set(handle,v);launches.push({spec,v});files.set(v.pid,[])
      return {handle}
    },
    async list(){return [...terms.values()].filter(v=>v.alive).map(v=>({handle:v.handle,labels:v.labels,alive:true}))},
    async kill(handle){terms.get(handle).alive=false}
  }
  const source={home:root,places:()=>[{id:'project',root:project,repoId:'p',name:'P'}],rulings:()=>[]}
  async function start(){
    agents=openAgents({dir:join(root,'agent'),db:join(root,'agent.sqlite'),terminal,find:async()=>({claude:'/fixture/claude',codex:'/fixture/codex'}),
      after:()=>()=>{},clock:Date.now,codexHome:home,codexObserve:observeCodexRoom(home,{files:async pid=>files.get(pid)}),
      roomReady:row=>rooms?.beforePaste(row),log:err=>assert.fail(err)})
    tabs=await openTabBook({path:join(root,'tabs.sqlite'),terminals,agents,resolveCwd:key=>bots.homes.pathOf(key)})
    bridge=createRoomSeats({db:join(root,'bridge.sqlite'),driver:agents.seats,roster:bots.roster,clock:c.deps.clock,
      placeOf:id=>rooms.list().find(g=>g.id===id)?.folderWorkspaceId,openSeat:roomSeatOpener(tabs,()=>bots.list())})
    rooms=createRoomService({lib,db:join(root,'rooms.sqlite'),roster:bots.roster,homes:bots.homes,seats:bridge,
      clock:c.deps.clock,ids:c.deps.ids,emit:()=>{},projectSource:source})
    methods=new Map();registerRoomRpc({method:(name,fn)=>methods.set(name,fn)},rooms)
    await rooms.ready
  }
  async function stop(){await rooms.close();await bridge.close();tabs.close();agents.close()}
  scope.after(stop);await start()
  const call=(name,args)=>methods.get('bots.groups.'+name)(args,{caller:{kind:'desktop'}})
  const {group}=await call('create',{name:'Mixed native room',botIds:members.map(m=>m.id)})
  const groupId=group.id
  const {choices}=await call('project',{groupId,choices:true})
  await call('setProject',{groupId,revision:1,key:choices[0].key,rulings:false})
  const send=(text,extra={})=>call('send',{groupId,revision:2,messageId:randomUUID(),text,...extra})
  const read=async(extra={})=>(await call('read',{groupId,...extra})).messages
  const tick=async()=>{await agents.seats.tick();await bridge.replay()}
  function hook(v,name,extra={}){
    writeFileSync(join(root,'agent','spool',String(++hookSeq).padStart(8,'0')+'.json'),
      JSON.stringify({seat:v.labels.murcott_dispatch,at:Date.now(),event:{session_id:'claude-'+v.pid,hook_event_name:name,...extra}}))
  }
  const event=payload=>({type:'event_msg',payload})
  const write=(file,...rows)=>appendFileSync(file,rows.map(r=>JSON.stringify(r)).join('\n')+'\n')
  function rollout(v,id=randomUUID(),cwd=project){
    const file=join(day,'rollout-2026-12-30T01-02-03-'+id+'.jsonl')
    write(file,{type:'session_meta',payload:{id,cwd,source:'cli',history_mode:'paginated'}})
    files.set(v.pid,[file])
    return {file,id}
  }
  function codexTurn(v,log,turn,prompt,reply) {
    write(log.file,event({type:'task_started',turn_id:turn,root_turn_id:turn}),
      {type:'turn_context',payload:{turn_id:turn,cwd:project}},
      event({type:'item_completed',thread_id:log.id,turn_id:turn,item:{type:'UserMessage',content:[{type:'text',text:prompt}]}}),
      event({type:'item_completed',thread_id:log.id,turn_id:turn,item:{type:'AgentMessage',phase:'final_answer',content:[{type:'Text',text:reply}]}}),
      event({type:'task_complete',turn_id:turn,root_turn_id:turn,last_agent_message:reply}))
    v.status='done'
  }
  return {group,project,home,launches,pastes,files,call,send,read,tick,hook,rollout,write,event,codexTurn,
    get agents(){return agents},get tabs(){return tabs},async restart(){await stop();await start()}}
}

test('production room opener runs Codex natively, waits for trust, reads its own rollout and resumes the same conversation',async t=>{
  const h=await nativeHost(t),messageId=randomUUID()
  const {message}=await h.send('@Aster @Birch compare',{messageId})
  const [{spec:cs,v:cv},{spec:bs,v:bv}]=h.launches
  assert.equal(cs.argv[0],'/fixture/claude')
  assert.deepEqual(cs.argv.slice(-2),['--add-dir',h.project])
  assert.equal(bs.cwd,h.project)
  assert.deepEqual(bs.argv,['/fixture/codex','--cd',h.project,'--ask-for-approval','on-request'])
  assert.equal(bs.env.MURCOTT_SEAT,undefined);assert.equal(bs.env.MURCOTT_HOOK_SPOOL,undefined)
  assert.equal(new Set(message.turns.map(t=>t.sessionId)).size,2)
  h.hook(cv,'SessionStart',{cwd:cs.cwd});await h.tick()
  assert.deepEqual(h.pastes.map(p=>p.agent),['claude'])
  const cid=cv.labels.murcott_dispatch,bid=bv.labels.murcott_dispatch
  assert.equal(h.agents.seats.outbox(bid)[0].status,'queued')
  // Native approval is a terminal action only; a later observed idle is proof.
  bv.status='idle';await h.tick();assert.deepEqual(h.pastes.map(p=>p.agent),['claude','codex'])
  const log=h.rollout(bv)
  h.codexTurn(bv,log,'native-turn-1',h.pastes[1].body,'Codex answer')
  await h.tick()
  assert.equal((await h.read())[0].turns[1].reply,'Codex answer')
  assert.equal((await h.read())[0].turns[0].reply,undefined)
  h.hook(cv,'UserPromptSubmit',{prompt_id:'c1',prompt:h.pastes[0].body});h.hook(cv,'Stop',{prompt_id:'c1',last_assistant_message:'Claude answer'})
  cv.status='done';await h.tick()
  assert.deepEqual((await h.read())[0].turns.map(r=>r.reply),['Claude answer','Codex answer'])
  await h.restart();await h.send('@Aster @Birch compare',{messageId});await h.tick()
  assert.equal(h.pastes.length,2);assert.equal(h.launches.length,2)
  await h.send('@Birch continue');await h.tick()
  assert.equal(h.pastes.length,3)
  h.codexTurn(bv,log,'native-turn-2',h.pastes[2].body,'Continued');await h.tick()
  assert.equal((await h.read())[1].turns[0].reply,'Continued')
  await h.tabs.closeTab({worktree:h.group.folderWorkspaceId,tabId:bid})
  await h.send('@Birch resume')
  const {spec:rs,v:rv}=h.launches.at(-1)
  assert.deepEqual(rs.argv,['/fixture/codex','resume',log.id,'--cd',h.project,'--ask-for-approval','on-request'])
  assert.notEqual(rv.labels.murcott_dispatch,bid)
  assert.notEqual(rv.labels.murcott_dispatch,cid)
  h.files.set(rv.pid,[log.file]);rv.status='idle';await h.tick()
  assert.equal(h.pastes.length,4)
  h.codexTurn(rv,log,'native-turn-3',h.pastes[3].body,'Resumed');await h.tick()
  assert.equal((await h.read())[2].turns[0].reply,'Resumed')
  const {threadId}=await h.call('newThread',{groupId:h.group.id})
  await h.send('@Birch thread',{threadId})
  const {spec:ts,v:tv}=h.launches.at(-1)
  assert.deepEqual(ts.argv,['/fixture/codex','--cd',h.project,'--ask-for-approval','on-request'])
  tv.status='idle';await h.tick();const threadLog=h.rollout(tv)
  h.codexTurn(tv,threadLog,'native-thread',h.pastes.at(-1).body,'Thread answer');await h.tick()
  assert.equal((await h.read({threadId}))[0].turns[0].reply,'Thread answer')
  assert.equal((await h.read()).length,3)
})

test('native receipt refuses a different owner prompt, wrong root and ambiguous open rollout',async t=>{
  const h=await nativeHost(t)
  await h.send('@Birch queued');const {v}=h.launches[0]
  v.status='idle'
  const first=h.rollout(v),second=h.rollout(v)
  h.files.set(v.pid,[first.file,second.file]);await h.tick();assert.equal(h.pastes.length,0)
  h.files.set(v.pid,[]);v.cwd=h.project+' changed';await h.tick();assert.equal(h.pastes.length,0)
  v.cwd=h.project;await h.tick();assert.equal(h.pastes.length,1)
  h.files.set(v.pid,[first.file]);h.codexTurn(v,first,'other-turn','not our submitted text','foreign reply')
  await h.tick()
  assert.equal((await h.read())[0].turns[0].reply,undefined)
  assert.match((await h.read())[0].turns[0].error,/codex_other_turn/)
  await h.send('@Birch still queued');await h.tick();assert.equal(h.pastes.length,1)
})

test('native queued line rechecks selected project and never types after replacement',async t=>{
  const h=await nativeHost(t)
  await h.send('@Birch private');const {v}=h.launches[0]
  await h.tick();assert.equal(h.pastes.length,0)
  renameSync(h.project,h.project+'-old');mkdirSync(h.project)
  v.status='idle';await h.tick()
  assert.equal(h.pastes.length,0)
  assert.equal((await h.read())[0].turns[0].failure.code,'roomProjectChanged')
})

test('native rollout association rejects wrong project, symlink, and partial JSONL until a complete line arrives',async t=>{
  const h=await nativeHost(t)
  await h.send('@Birch verify');const {v}=h.launches[0]
  const wrong=h.rollout(v,randomUUID(),h.project+'-other')
  const seat={native:{cwd:h.project,launchAt:1},sessionId:null}
  const obs=observeCodexRoom(h.home,{files:async()=>[wrong.file]})
  const facts={alive:true,foreground:{pid:v.pid,name:'codex',cwd:h.project}}
  assert.deepEqual(await obs(seat,facts),{changed:true})
  const proper=h.rollout(v)
  const alias=proper.file.replace(proper.id,randomUUID())
  symlinkSync(proper.file,alias)
  assert.deepEqual(await observeCodexRoom(h.home,{files:async()=>[alias]})(seat,facts),{changed:true})
  appendFileSync(proper.file,'{"type":"event_msg"')
  const read=observeCodexRoom(h.home,{files:async()=>[proper.file]})
  const older=await read({native:{...seat.native,launchAt:Date.now()+1000},sessionId:null},facts)
  assert.equal(older.preexisting,true);assert.equal(older.records,undefined)
  const snapshot=await read(seat,facts)
  assert.equal(snapshot.caughtUp,false);assert.equal(snapshot.records.length,1)
  appendFileSync(proper.file,',"payload":{"type":"task_started","turn_id":"a"}}\n')
  const next=await read({native:{...seat.native,identity:snapshot.identity,cursor:snapshot.cursor},sessionId:proper.id,transcriptPath:proper.file},facts)
  assert.equal(next.caughtUp,true);assert.equal(next.records[0].payload.turn_id,'a')
})

test('native receipt survives host restart mid-turn without re-paste or cross-thread reuse',async t=>{
  const h=await nativeHost(t),messageId=randomUUID()
  await h.send('@Birch once',{messageId})
  const {v}=h.launches[0];v.status='idle';await h.tick()
  const log=h.rollout(v),turn='durable-turn'
  h.write(log.file,h.event({type:'task_started',turn_id:turn,root_turn_id:turn}),
    h.event({type:'item_completed',turn_id:turn,thread_id:log.id,item:{type:'UserMessage',content:[{type:'text',text:h.pastes[0].body}]}}))
  await h.tick()
  const row=h.agents.seats.outbox(v.labels.murcott_dispatch)[0]
  assert.equal(row.promptId,turn);assert.equal(row.status,'sent')
  await h.restart();await h.send('@Birch once',{messageId});await h.tick()
  assert.equal(h.pastes.length,1)
  h.write(log.file,h.event({type:'task_complete',turn_id:turn,root_turn_id:turn,last_agent_message:'once only'}))
  v.status='done';await h.tick();await h.tick()
  assert.deepEqual((await h.read()).map(m=>m.turns[0].reply),['once only'])
  const {threadId}=await h.call('newThread',{groupId:h.group.id})
  await h.send('@Birch second thread',{threadId})
  const other=h.launches.at(-1).v
  h.files.set(other.pid,[log.file]);other.status='idle';await h.tick()
  assert.equal(h.pastes.length,1)
  const [thread]=await h.read({threadId})
  assert.equal(thread.turns[0].reply,undefined)
  assert.match(thread.turns[0].error,/codex_conversation_conflict/)
  // Closing the original owner does not give a fresh discussion permission
  // to resume its session. Historical association is still reserved.
  await h.tabs.closeTab({worktree:h.group.folderWorkspaceId,tabId:v.labels.murcott_dispatch})
  const third=await h.call('newThread',{groupId:h.group.id})
  await h.send('@Birch third thread',{threadId:third.threadId})
  const fresh=h.launches.at(-1).v
  h.files.set(fresh.pid,[log.file]);fresh.status='idle';await h.tick()
  assert.equal(h.pastes.length,1)
  assert.match((await h.read({threadId:third.threadId}))[0].turns[0].error,/codex_conversation_conflict/)
})
