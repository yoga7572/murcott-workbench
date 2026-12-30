import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { appendFileSync,mkdirSync,readFileSync,readdirSync,rmSync,writeFileSync } from 'node:fs'
import { dirname,join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { zstdCompressSync } from 'node:zlib'
import { openRecords } from '../core/ui/store.mjs'
import { temp } from './n7-fixture.mjs'
import { boot,cardOf,gitIn,seat,looked,until,ASK } from './app-fixture.mjs'

// Synthetic session files. Field names follow Claude Code 2.1 and Codex 0.179; every text is made up.
const sample=JSON.parse(readFileSync(new URL('./ui-v1/activity.json',import.meta.url),'utf8'))
const shape=o=>Object.keys(o).sort(), line=r=>JSON.stringify(r)+'\n', now=()=>new Date().toISOString()
function claudeFile(x,cwd,session=randomUUID(),extra={}) {
  const file=join(x.homes.claude,cwd.replace(/[^A-Za-z0-9]/g,'-'),session+'.jsonl')
  mkdirSync(dirname(file),{recursive:true})
  const base=()=>({isSidechain:false,uuid:randomUUID(),timestamp:now(),cwd,sessionId:session,entrypoint:'cli',version:'2.1.354',...extra})
  const add=r=>{appendFileSync(file,line(r));return r}
  const assistant=(content,more={})=>add({...base(),type:'assistant',message:{role:'assistant',model:'m',content:[content]},...more})
  const user=(content,more={})=>add({...base(),type:'user',message:{role:'user',content},...more})
  return {file,base,add,assistant,user,human:(s,more={})=>user(s,{origin:{kind:'human'},...more}),
    say:s=>assistant({type:'text',text:s}),
    use:(id,name,input)=>assistant({type:'tool_use',id,name,input}),
    done:(id,content,is_error=false)=>user([{type:'tool_result',tool_use_id:id,content,is_error}])}
}
function codexFile(x,cwd,meta={}) {
  const d=new Date(), p=n=>String(n).padStart(2,'0'), day=[d.getFullYear(),p(d.getMonth()+1),p(d.getDate())], id=randomUUID()
  const dir=join(x.homes.codex,...day.map(String));mkdirSync(dir,{recursive:true})
  const file=join(dir,'rollout-'+day.join('-')+'T'+[d.getHours(),d.getMinutes(),d.getSeconds()].map(p).join('-')+'-'+id+'.jsonl')
  const add=(type,payload)=>appendFileSync(file,line({timestamp:now(),type,payload}))
  add('session_meta',{id,cwd,source:'cli',history_mode:'paginated',timestamp:now(),base_instructions:{text:'x'.repeat(9000)},...meta})
  add('turn_context',{cwd})
  return {file,add,item:item=>add('event_msg',{type:'item_completed',thread_id:id,item:{id:randomUUID(),...item}})}
}
async function started(t,body={},options={}) {
  const x=await boot(t,options)
  const r=await x.ui.post('/ui/start',{id:'T1',text:ASK,seat:'claude',...body}), term=x.backend.terminals[0]
  const activity=(after='',ref=r.dispatch)=>x.ui.get('/ui/tasks/T1/activity?dispatch='+ref+(after && '&after='+after))
  return Object.assign(x,{r,term,activity})
}
const handed=async x=>{x.term.status='idle';await until(()=>x.term.typed.length===1);await until(async()=>(await cardOf(x,x.r.dispatch)).stage==='sent')}
const idle=x=>{x.term.turn++;x.term.status='done'}
const say=(x,id,text,more={})=>x.ui.post('/ui/tasks/T1/say',{id,text,to:'claude',mode:'main',...more})
const delivery=async(x,id)=>(await cardOf(x,id)).delivery
const brief=i=>i.kind==='text' ? [i.by,i.text] : [i.name,i.title,i.status,i.detail]
function listen(t,x) {
  const frames=[], req=http.get(x.app.origin+'/ui/events',{headers:{Cookie:x.ui.cookie}},res=>res.on('data',d=>
    frames.push(...String(d).split('\n').filter(l=>l.startsWith('data: ')))))
  t.after(()=>req.destroy());req.on('error',()=>{});return frames
}

test('one step: task, dispatch, terminal, and the packet once when the CLI is first idle',async t=>{
  const x=await started(t,{text:'Fix the entry\nin all four places'}), {r,term,ui}=x
  assert.deepEqual(r,{protocol:1,task:'T1',dispatch:'T1.dispatch'})
  const v=await ui.get('/ui/tasks/T1')
  assert.deepEqual(v.task,{id:'T1',title:'Fix the entry',acceptance:'Fix the entry\nin all four places',devices:0})
  assert.equal(x.backend.terminals.length,1);assert.equal(term.typed.length,0)
  let c=await cardOf(x,r.dispatch);assert.deepEqual([c.stage,c.fault,c.actions],['opened','not_ready',[]])
  assert.equal((await ui.get('/ui/state')).tasks[0].needsMe,false)
  term.status='blocked';await until(async()=>(await cardOf(x,r.dispatch)).fault==='awaiting_answer')
  assert.equal((await ui.get('/ui/state')).tasks[0].needsMe,true);assert.equal((await x.activity()).state,'waiting')
  await looked(x);assert.equal(term.typed.length,0,'nothing is typed into a question')
  await handed(x);assert.match(term.typed[0],/^Task packet: "/)
  idle(x);await until(async()=>(await cardOf(x,r.dispatch)).stage==='ended')
  await x.restart();await looked(x);assert.equal(term.typed.length,1)
  assert.deepEqual(await x.ui.post('/ui/start',{id:'T1',text:'Fix the entry\nin all four places',seat:'claude'}),r)
  assert.equal(x.backend.terminals.length,1)
})
test('a request given only as words is stated once under requirements and acceptance',async t=>{
  for(const text of [ASK,'Fix the entry\nin all four places','  Fix the entry\n','x'.repeat(230)]) {
    const x=await started(t,{text});await handed(x)
    const packet=readFileSync(JSON.parse(x.term.typed[0].slice('Task packet: '.length).match(/^"[^"]+"/)[0]),'utf8')
    assert.equal(packet.split('## Requirements and acceptance criteria\n')[1].split('\n\n## Your role')[0],text)
  }
})
test('a title that says something else stays beside the acceptance',async t=>{
  const x=await started(t,{title:'Entry links',acceptance:'all four pass'});await handed(x)
  const packet=readFileSync(JSON.parse(x.term.typed[0].slice('Task packet: '.length).match(/^"[^"]+"/)[0]),'utf8')
  assert.ok(packet.includes('## Requirements and acceptance criteria\nEntry links\nall four pass\n\n'))
})
test('a typed title that is the first 200 characters of a longer line stays; one the host cut does not, also after a restart',async t=>{
  const head='A'.repeat(200), text=head+'B'
  const criteria=async(x,ref,n)=>{
    await x.restart();await x.ui.post('/ui/dispatch/'+ref+'/open',{id:ref+'-o'})
    const term=x.backend.terminals[n];term.status='idle'
    await until(async()=>(await cardOf(x,ref,ref.split('.')[0])).actions.includes('send'))
    await x.ui.post('/ui/dispatch/'+ref+'/send',{id:ref+'-s'})
    return readFileSync(JSON.parse(term.typed[0].slice('Task packet: '.length).match(/^"[^"]+"/)[0]),'utf8')
      .split('## Requirements and acceptance criteria\n')[1].split('\n\n## Your role')[0]
  }
  const x=await boot(t), many='First line\nSecond line'
  const cases=[['typed',{text,title:head},head+'\n'+text],['cut',{text},text],
    ['multi',{text:many,title:many},many],['other',{text,acceptance:'all four pass'},head+'\nall four pass']]
  for(const [n,[id,body,want]] of cases.entries()) {
    await x.ui.post('/ui/tasks',{id,...body})
    await x.ui.post('/ui/tasks/'+id+'/dispatch',{id:id+'.d',seat:'claude',role:'dev'})
    assert.equal(await criteria(x,id+'.d',n),want,id)
  }
})
test('a task whose creation failed half way keeps the truth about its title when it is sent again',async t=>{
  const x=await boot(t), head='A'.repeat(200), text=head+'B', {DatabaseSync}=await import('node:sqlite')
  const db=new DatabaseSync(join(x.p.data,'projects','demo','app.sqlite'));t.after(()=>db.close())
  const cases=[['note','settings',"NEW.name LIKE 'title-from:%'",{text},text],
    ['row','tasks','1',{text},text],['named','tasks','1',{text,title:head},head+'\n'+text]]
  for(const [n,[id,table,when,again,want]] of cases.entries()) {
    db.exec(`CREATE TRIGGER broken BEFORE INSERT ON ${table} WHEN ${when} BEGIN SELECT RAISE(ABORT,'disk trouble'); END`)
    await assert.rejects(x.ui.post('/ui/tasks',{id,text}),/disk trouble/)
    db.exec('DROP TRIGGER broken')
    await x.ui.post('/ui/tasks',{id,...again})
    await x.ui.post('/ui/tasks/'+id+'/dispatch',{id:id+'.d',seat:'claude',role:'dev'})
    await x.ui.post('/ui/dispatch/'+id+'.d/open',{id:id+'.o'})
    const term=x.backend.terminals[n];term.status='idle'
    await until(async()=>(await cardOf(x,id+'.d',id)).actions.includes('send'))
    await x.ui.post('/ui/dispatch/'+id+'.d/send',{id:id+'.s'})
    const packet=readFileSync(JSON.parse(term.typed[0].slice('Task packet: '.length).match(/^"[^"]+"/)[0]),'utf8')
    assert.equal(packet.split('## Requirements and acceptance criteria\n')[1].split('\n\n## Your role')[0],want,id)
  }
})
test('a restart before the CLI is ready still hands the packet over, once',async t=>{
  const x=await started(t);x.term.status='blocked';await x.restart();assert.equal(x.term.typed.length,0)
  await handed(x);await x.restart();idle(x);await looked(x);assert.equal(x.term.typed.length,1)
})
test('an uncertain automatic hand-over is reported and never repeated',async t=>{
  const x=await started(t);x.backend.mode.send='ack-lost';x.term.status='idle'
  await until(async()=>(await cardOf(x,x.r.dispatch)).fault==='send_unknown')
  x.backend.mode.send=null;await x.restart();await looked(x);assert.equal(x.term.typed.length,1)
})
test('a start whose terminal fails leaves a card that can be opened; the packet then goes out by itself',async t=>{
  const x=await boot(t);x.backend.mode.create='refused'
  const r=await x.ui.post('/ui/start',{id:'T1',text:ASK,seat:'claude'}), c=await cardOf(x,r.dispatch)
  assert.deepEqual([c.stage,c.fault,c.actions],['pending','open_failed',['open']])
  x.backend.mode.create=null;await x.ui.post('/ui/dispatch/'+r.dispatch+'/open',{id:'o'})
  await handed(Object.assign(x,{r,term:x.backend.terminals[0]}))
})
test('start refuses before it creates anything; dispatch takes the same start',async t=>{
  const x=await boot(t,{max:1}), {ui}=x
  await assert.rejects(ui.post('/ui/start',{id:'T1',text:ASK,seat:'nobody'}),{code:'bad_request'})
  await assert.rejects(ui.post('/ui/start',{id:'T1',seat:'claude'}),{code:'bad_request'})
  await ui.post('/ui/tasks',{id:'T1',text:ASK})
  await assert.rejects(ui.post('/ui/tasks/T1/dispatch',{id:'d1',seat:'claude',role:'dev',start:'yes'}),{code:'bad_request'})
  await ui.post('/ui/tasks/T1/dispatch',{id:'d1',seat:'claude',role:'dev',start:true})
  await handed(Object.assign(x,{r:{dispatch:'d1'},term:x.backend.terminals[0]}))
  await assert.rejects(ui.post('/ui/start',{id:'T2',text:ASK,seat:'claude'}),{code:'worktree_limit'})
  assert.deepEqual((await ui.get('/ui/state')).tasks.map(t=>t.id),['T1'])
})

test('the owner\'s words are typed as written, in order, only when idle, and after the receipt too',async t=>{
  const x=await started(t), {term}=x
  await say(x,'m0','before the packet');assert.equal(await delivery(x,'m0'),'queued')
  await handed(x);const frames=listen(t,x);await until(()=>frames.length===1)
  const many='第一行 `code`\n\n  - "引號" $HOME \\ 🍇\n\t最後一行'
  await say(x,'m1',many);await say(x,'m2','second')
  assert.deepEqual([await delivery(x,'m1'),term.typed.length],['queued',1])
  idle(x);await until(()=>term.typed.length===2);assert.equal(term.typed[1],'before the packet')
  await looked(x);assert.equal(term.typed.length,2,'one at a time')
  const seen=frames.length;idle(x);await until(()=>term.typed.length===3);assert.equal(term.typed[2],many,'one paste, not one per line')
  await until(async()=>await delivery(x,'m1')==='sent' && frames.length>seen);assert.equal(await delivery(x,'m2'),'queued')
  idle(x);await until(()=>term.typed.length===4)
  const git=gitIn(term.cwd,x.p.home);writeFileSync(join(term.cwd,'entry.mjs'),'x\n');git('add','-A');git('commit','-qm','w')
  await seat(term,['candidate','n']);assert.equal((await seat(term,['receipt','--done'],'ok\n')).code,0)
  assert.equal((await cardOf(x,x.r.dispatch)).stage,'received')
  await say(x,'m3','one more thing');idle(x);await until(()=>term.typed.length===5)
  await until(async()=>await delivery(x,'m3')==='sent');assert.equal((await x.activity()).state,'working')
})
// AC-10: the seat is working; the owner asks about progress, then adds something.
test('a side question never reaches a terminal; it stays in the record of the task',async t=>{
  const x=await started(t), {term}=x;await handed(x)
  await say(x,'q1','目前進度如何？',{mode:'aside'});await say(x,'m1','也要處理 Windows');await say(x,'q2','還要多久？',{mode:'aside'})
  await say(x,'q3','誰有空看一下？',{to:null,mode:'aside'})
  assert.equal(term.typed.length,1,'nothing is typed while the seat works')
  idle(x);await until(()=>term.typed.length===2);assert.equal(term.typed[1],'也要處理 Windows')
  await until(async()=>await delivery(x,'m1')==='sent')
  // Neither the next idle moment nor a restart brings one out.
  idle(x);await looked(x);await say(x,'q4','閒下來也不打字',{mode:'aside'})
  await x.restart();await looked(x);assert.equal(term.typed.length,2)
  const cards=(await x.ui.get('/ui/tasks/T1')).cards.filter(c=>c.mode==='aside')
  assert.deepEqual(cards.map(c=>[c.id,c.to,c.text,c.delivery]),[['q1','claude','目前進度如何？','none'],['q2','claude','還要多久？','none'],
    ['q3',null,'誰有空看一下？','none'],['q4','claude','閒下來也不打字','none']])
  assert.deepEqual((await x.ui.get('/ui/search?q='+encodeURIComponent('進度如何'))).hits.map(h=>[h.source,h.task,h.ref]),[['message','T1','q1']])
})
test('a side question an older version had queued is not typed either',async t=>{
  const x=await started(t);await handed(x);await say(x,'q1','old',{mode:'aside'})
  const r=openRecords(join(x.p.data,'projects','demo'));r.putOut('q1','T1',x.r.dispatch);assert.equal(r.out('q1'),'queued');r.close()
  await say(x,'m1','new');idle(x);await until(()=>x.term.typed.length===2)
  assert.equal(x.term.typed[1],'new');assert.equal(await delivery(x,'q1'),'none')
})
test('a side question leaves the question of a seat open; an answer closes it',async t=>{
  const x=await started(t);await handed(x);assert.equal((await seat(x.term,['ask','Which folder?'])).code,0)
  const open=async()=>(await x.ui.get('/ui/tasks/T1')).cards.find(c=>c.type==='question').open
  await say(x,'q1','how far along?',{mode:'aside'});assert.equal(await open(),true)
  await say(x,'m1','the second one');assert.equal(await open(),false)
})
test('queued words survive a restart; an attempt that was cut off is unknown and not repeated',async t=>{
  const x=await started(t);await handed(x)
  await say(x,'m1','later');await x.restart();assert.equal(await delivery(x,'m1'),'queued')
  idle(x);await until(()=>x.term.typed.length===2)
  x.backend.mode.send='ack-lost';await say(x,'m2','doubtful');idle(x)
  await until(async()=>await delivery(x,'m2')==='unknown');x.backend.mode.send=null
  await x.restart();idle(x);await looked(x)
  assert.equal(await delivery(x,'m2'),'unknown');assert.deepEqual(x.term.typed.slice(1),['later','doubtful'])
})
test('a host that stopped while typing does not know whether the words arrived',t=>{
  const root=temp(t);let r=openRecords(root)
  for(const id of ['a','b']) r.putOut(id,'T','d')
  r.setOut('a','sending');r.close();r=openRecords(root)
  assert.deepEqual([r.out('a'),r.out('b'),r.nextOut('d').id],['unknown','queued','b']);r.close()
})
test('a refused attempt stays queued; words that started no work are unknown; no terminal means only recorded',async t=>{
  const x=await started(t);await handed(x);idle(x)
  await assert.rejects(say(x,'e','a\x1b[201~\rb'),{code:'bad_request'})
  await say(x,'q','a\x1b[31mb',{mode:'aside'}) // nothing acts on it: it is never typed
  x.backend.mode.send='refused';await say(x,'m1','hold on');await new Promise(r=>setTimeout(r,300))
  assert.equal(await delivery(x,'m1'),'queued');assert.equal(x.term.typed.length,1)
  x.backend.mode.send=null;x.backend.mode.started=false
  await until(async()=>await delivery(x,'m1')==='unknown');assert.equal(x.term.typed.length,2)
  await say(x,'m2','too late');x.term.alive=false;await until(async()=>await delivery(x,'m2')==='none')
  await say(x,'m3','nobody');assert.equal(await delivery(x,'m3'),'none')
  await say(x,'m4','not started',{to:'codex'});assert.equal(await delivery(x,'m4'),'none')
})

test('Claude Code: words and tools of this checkout only, in the frozen shape',async t=>{
  const x=await started(t);assert.equal((await x.activity()).source,'none')
  await handed(x);const {cwd}=x.term, f=claudeFile(x,cwd)
  appendFileSync(f.file,line({type:'mode',mode:'normal',sessionId:'s'})+'not json\n')
  f.human(x.term.typed[0]);f.assistant({type:'thinking',thinking:'PRIVATE',signature:'s'})
  f.say('**Looking** at it, token=abcdef123456')
  f.use('u1','Read',{file_path:join(cwd,'entry.mjs')});f.done('u1','1 one\n2 two')
  f.use('u2','Bash',{command:'node --test \\\n  tests',description:'Run'});f.done('u2','\x1b[31mtests 4\x1b[0m\npass 3\npassword: hunter22222\nfail 1',true)
  f.use('u3','Edit',{file_path:join(cwd,'entry.mjs'),old_string:'a'})
  f.human('continue please');f.human('Look',{isMeta:true});f.user('<task-notification>x</task-notification>',{origin:{kind:'task-notification'}})
  f.user('<command-name>/model</command-name><command-args>opus</command-args>');f.user('<local-command-stdout>PRIVATE</local-command-stdout>')
  f.user('PRIVATE summary',{isCompactSummary:true});f.user([{type:'text',text:'[Request interrupted by user]'}],{rowSource:'harness'})
  f.add({...f.base(),type:'attachment',attachment:{type:'queued_command',prompt:'typed while busy',origin:{kind:'human'},source_uuid:'q'}})
  f.human('typed while busy',{uuid:'q'})
  f.add({...f.base(),type:'attachment',isMeta:true,attachment:{type:'queued_command',prompt:'PRIVATE',origin:{kind:'human'}}})
  f.add({...f.base(),type:'attachment',attachment:{type:'queued_command',prompt:'PRIVATE',origin:{kind:'peer'}}})
  f.human('PRIVATE synthetic',{isSynthetic:true})
  f.assistant({type:'text',text:'PRIVATE side'},{isSidechain:true});f.assistant({type:'text',text:'PRIVATE elsewhere'},{cwd:'/private'})
  f.assistant({type:'text',text:'No response requested.'},{message:{role:'assistant',model:'<synthetic>',content:[{type:'text',text:'PRIVATE'}]}})
  // Neither a session of another directory with the same folder name, nor one the seat started, nor an older one.
  claudeFile(x,cwd,'other',{cwd:cwd.replace(/-/g,'_')}).say('PRIVATE');claudeFile(x,cwd,'print',{entrypoint:'sdk-cli'}).say('PRIVATE')
  claudeFile(x,cwd,'old',{timestamp:'2020-01-01T00:00:00Z'}).say('PRIVATE')
  const a=await x.activity();assert.deepEqual(shape(a),shape(sample));assert.ok(!JSON.stringify(a).includes('PRIVATE'))
  assert.deepEqual(shape(a.items[0]),shape(sample.items[0]));assert.deepEqual(shape(a.items[1]),shape(sample.items[1]))
  assert.deepEqual([a.dispatch,a.seat,a.source,a.state,a.more],['T1.dispatch','claude','session','working',false])
  assert.deepEqual(a.items.map(brief),[['seat','**Looking** at it, [redacted]'],['Read','entry.mjs','ok',null],
    ['Bash','node --test \\ tests','error','tests 4\npass 3\n[redacted]\nfail 1'],['Edit','entry.mjs','running',null],
    ['owner','continue please'],['owner','/model opus'],['owner','typed while busy']])
  assert.match(a.items[0].at,/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d$/)
})
test('only what came later is returned: half lines, long output, a later result, a second file',async t=>{
  const x=await started(t);await handed(x);const {cwd}=x.term, f=claudeFile(x,cwd)
  f.use('u1','Bash',{command:'sleep 9'});const first=await x.activity();assert.equal(first.items[0].status,'running')
  assert.deepEqual((await x.activity(first.cursor)).items,[])
  const half=line({...f.base(),type:'assistant',message:{role:'assistant',content:[{type:'text',text:'後半🍇'}]}}), b=Buffer.from(half)
  const at=b.indexOf(Buffer.from('🍇'))+2
  appendFileSync(f.file,b.subarray(0,at));assert.deepEqual((await x.activity(first.cursor)).items,[])
  appendFileSync(f.file,b.subarray(at));let a=await x.activity(first.cursor);assert.deepEqual(a.items.map(brief),[['seat','後半🍇']])
  f.done('u1','x'.repeat(50000)+'\nend');a=await x.activity(a.cursor)
  assert.equal(a.items.length,1);assert.equal(a.items[0].id,first.items[0].id);assert.equal(a.items[0].status,'ok')
  assert.ok(a.items[0].detail.length<2100 && a.items[0].detail.endsWith('\nend'))
  // Resumed as a copy: the earlier rows come again under the same uuids, then new ones.
  const g=claudeFile(x,cwd);writeFileSync(g.file,readFileSync(f.file));g.say('in the new file')
  a=await x.activity(a.cursor);assert.deepEqual(a.items.map(brief),[['seat','in the new file']])
  // Rewritten in place, shorter: read again without repeating anything.
  writeFileSync(f.file,line(f.say('kept')));a=await x.activity(a.cursor);assert.deepEqual(a.items.map(brief),[['seat','kept']])
  assert.equal((await x.activity('nonsense')).items.length,4)
  x.term.alive=false;await until(async()=>(await x.activity()).state==='finished')
})
test('a long conversation comes in pages that add up; a very long row does not stop it',async t=>{
  const x=await started(t);await handed(x);const f=claudeFile(x,x.term.cwd)
  for(let i=0;i<450;i++) f.say('n'+i)
  f.done('nothing','z'.repeat(3*1024*1024));f.say('last')
  const got=[];let a={cursor:'',more:true},n=0
  while(a.more) {a=await x.activity(a.cursor);got.push(...a.items);n++}
  assert.equal(n,3);assert.deepEqual(got.map(i=>i.text),[...Array(450).keys()].map(i=>'n'+i).concat('last'))
  assert.equal(new Set(got.map(i=>i.id)).size,451)
})
test('an open page is told about new activity without asking, and not when nothing changed',async t=>{
  const x=await started(t);await handed(x);const f=claudeFile(x,x.term.cwd);f.say('one');await x.activity()
  const frames=listen(t,x);await until(()=>frames.length===1);await looked(x);assert.equal(frames.length,1)
  f.say('two');await until(()=>frames.length===2)
  await looked(x);assert.equal(frames.length,2)
})
test('Codex: finished actions take the place of the calls that announced them',async t=>{
  const x=await started(t,{seat:'codex'});await handed(x);const {cwd}=x.term, f=codexFile(x,cwd)
  codexFile(x,'/private').item({type:'AgentMessage',content:[{type:'Text',text:'PRIVATE'}]})
  codexFile(x,cwd,{source:'exec'}).item({type:'AgentMessage',content:[{type:'Text',text:'PRIVATE'}]})
  codexFile(x,cwd,{source:{subagent:'review'}}).item({type:'AgentMessage',content:[{type:'Text',text:'PRIVATE'}]})
  codexFile(x,cwd,{thread_source:'agent_created_thread'}).item({type:'AgentMessage',content:[{type:'Text',text:'PRIVATE'}]})
  f.add('response_item',{type:'message',role:'user',content:[{type:'input_text',text:'PRIVATE instructions'}]})
  f.item({type:'UserMessage',content:[{type:'text',text:x.term.typed[0]}]});f.item({type:'Reasoning',summary_text:['PRIVATE']})
  f.item({type:'AgentMessage',content:[{type:'Text',text:'On it'}]})
  f.add('response_item',{type:'custom_tool_call',call_id:'c1',name:'exec',input:'text(await tools.exec_command({cmd:"npm \\"test\\""}));',status:'completed'})
  let a=await x.activity();assert.deepEqual(a.items.map(brief),[['seat','On it'],['shell','npm "test"','running',null]])
  f.item({type:'CommandExecution',command:['/bin/zsh','-lc','npm "test"'],cwd:'file://'+cwd,status:'completed',exit_code:1,aggregated_output:'fail 1\n'})
  f.item({type:'FileChange',status:'completed',changes:{[join(cwd,'a.mjs')]:{type:'add',content:'x'}}})
  f.add('response_item',{type:'custom_tool_call_output',call_id:'c1',output:[{type:'input_text',text:'Script completed'}]})
  f.item({type:'UserMessage',content:[{type:'text',text:'and now?'}]})
  const b=await x.activity(a.cursor);assert.equal(b.items[0].id,a.items[1].id)
  assert.deepEqual(b.items.map(brief),[['shell','npm "test"','error','fail 1'],['apply_patch','a.mjs','ok',null],['owner','and now?']])
  assert.ok(!JSON.stringify(await x.activity()).includes('PRIVATE'))
  // Codex compresses a file it no longer uses. Nothing is sent again, and a new reader still finds it.
  const all=(await x.activity()).items
  writeFileSync(f.file+'.zst',zstdCompressSync(readFileSync(f.file)));rmSync(f.file)
  assert.deepEqual((await x.activity(b.cursor)).items,[])
  await x.restart();assert.deepEqual((await x.activity()).items,all)
})
test('Codex: the older row format is read too',async t=>{
  const x=await started(t,{seat:'codex'});await handed(x);const f=codexFile(x,x.term.cwd,{history_mode:undefined})
  f.add('event_msg',{type:'user_message',message:'hello'});f.add('event_msg',{type:'agent_message',message:'hi'})
  f.add('response_item',{type:'message',role:'assistant',content:[{type:'output_text',text:'hi'}]})
  f.add('response_item',{type:'function_call',call_id:'c',name:'shell',arguments:JSON.stringify({command:['bash','-lc','ls']})})
  f.add('response_item',{type:'function_call_output',call_id:'c',output:JSON.stringify({output:'a\nb',metadata:{exit_code:2}})})
  assert.deepEqual((await x.activity()).items.map(brief),[['owner','hello'],['seat','hi'],['shell','ls','error','a\nb']])
})
test('activity of an unknown dispatch is refused and a missing session folder is no error',async t=>{
  const x=await started(t);rmSync(x.homes.claude,{recursive:true,force:true})
  assert.equal((await x.ui.raw('GET','/ui/tasks/T1/activity?dispatch=no')).status,404)
  const a=await x.activity();assert.deepEqual([a.source,a.items,a.more],['none',[],false]);assert.equal(readdirSync(x.p.trees).length,1)
})
