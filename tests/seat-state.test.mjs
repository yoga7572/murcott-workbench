import test from 'node:test'
import assert from 'node:assert/strict'
import { fixture } from './seat-fixtures/driver.mjs'
import { replay } from './seat-fixtures/replay.mjs'

test('信任視窗在任何事件前卡住：不送字也不按鍵，離開只結束席位，保留排隊', async t => {
  const x = fixture(t), term = x.states.get('a')
  x.enqueue('later')
  Object.assign(term, { idle:false, status:'blocked' })
  await x.tick(); await x.tick()
  assert.equal(x.seat().state, 'blocked')
  assert.deepEqual(x.sent, []); assert.equal(x.rows()[0].status, 'queued')
  term.alive = false; await x.tick(); await x.tick()
  assert.equal(x.seat().state, 'ended'); assert.equal(x.rows()[0].status, 'queued')
  assert.deepEqual(x.sent, [])
})

test('解除一般阻擋後仍需有效閒置證據；本人進行中的回合不會被插話', async t => {
  const x = fixture(t), term = x.states.get('a')
  x.put('SessionStart'); x.put('UserPromptSubmit', { prompt:'owner' })
  x.enqueue('later')
  term.status = 'blocked'; await x.tick(); assert.equal(x.seat().state, 'blocked')
  term.status = 'working'; await x.tick(); assert.equal(x.seat().state, 'busy')
  assert.deepEqual(x.sent, [])
  x.put('Stop'); Object.assign(term, { idle:true, status:'idle' }); await x.tick()
  assert.deepEqual(x.sent, [{ seat:'a', text:'later' }])
})

test('許可參數以 JSON 顯示，4096 個 Unicode 字元含截斷標記；未知終端不解除', async t => {
  const x = fixture(t), term = x.states.get('a')
  x.put('SessionStart'); x.put('UserPromptSubmit')
  x.put('PermissionRequest', { tool_name:'Bash', tool_input:{text:'🍇'.repeat(4100)} })
  term.status = 'blocked'; await x.tick()
  assert.equal(x.seat().permission.tool, 'Bash')
  const input = x.seat().permission.input
  assert.equal([...input].length, 4096); assert.ok(input.endsWith('…'))
  assert.ok(input.startsWith('{"text":"🍇'))
  term.status = null; await x.tick(); assert.equal(x.seat().state, 'permission')
  term.status = 'working'; await x.tick()
  assert.equal(x.seat().state, 'busy'); assert.equal(x.seat().permission, null)
  assert.deepEqual(x.sent, [])
})

test('席位名單等於持久資料；狀態時間只隨轉態改變，本人回合也保留文字', async t => {
  const x = fixture(t)
  assert.equal(x.seat().stateSince, 100)
  for (const k of ['transcriptPath','cwd','model','prompt','lastMessage','permission']) assert.equal(x.seat()[k], null)
  x.elapse(1); x.put('SessionStart', { model:'A' }); await x.tick()
  assert.equal(x.seat().stateSince, 101); x.elapse(2); await x.tick()
  assert.equal(x.seat().stateSince, 101)
  x.put('UserPromptSubmit', { prompt:'owner', model:'B' }); await x.tick()
  x.elapse(1); x.put('SubagentStart', {agent_id:'one', agent_type:'helper'}); await x.tick()
  assert.deepEqual(x.seat().subagents,[{id:'one', agentType:'helper', startedAt:104}])
  assert.equal(x.seat().stateSince,103)
  x.put('Stop', {last_assistant_message:'mine', model:'B'}); await x.tick()
  x.restart(); const s = x.seat()
  assert.equal(s.prompt,'owner'); assert.equal(s.lastMessage,'mine'); assert.equal(s.model,'B')
  assert.equal(s.cwd,'/Users/demo/project'); assert.ok(s.transcriptPath.endsWith('.jsonl'))
  assert.deepEqual(x.d.seats(), [s])
  x.put('SessionEnd'); await x.tick(); assert.deepEqual(x.seat().subagents, [])
})

test('實錄：啟動顯閒、許可顯 Bash/touch；回到工作即清除，Stop 回覆好了', async t => {
  const x = await replay(t,'permission',({step,s,items,prompt}) => {
    if (step.time === 4970) assert.equal(s.state,'idle')
    if (step.time === 17181) { assert.equal(s.state,'busy'); assert.equal(s.prompt,prompt) }
    if ([20819,20820].includes(step.time)) {
      assert.equal(s.state,'permission'); assert.equal(s.permission.tool,'Bash')
      assert.match(JSON.parse(s.permission.input).command,/touch/)
    }
    if (step.time === 25382) { assert.equal(s.state,'busy'); assert.equal(s.permission,null) }
    if (step.time === 28405) {
      assert.equal(s.state,'idle'); assert.equal(s.lastMessage,'好了'); assert.equal(items[0].status,'answered')
    }
  })
  assert.deepEqual(x.s.events('s1').filter(e => ['PreToolUse','PostToolUse'].includes(e.name)).map(e => e.disposition),
    ['tool_start','tool_end'])
})

test('升級既有資料庫：不猜舊狀態時間，不破壞舊回覆，重開可再用', async t => {
  const { DatabaseSync } = await import('node:sqlite')
  const { mkdtempSync,rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { openSeatStore } = await import('../core/seat/store.mjs')
  const dir = mkdtempSync(join(tmpdir(),'seat-upgrade-')), path = join(dir,'old.db')
  t.after(() => rmSync(dir,{recursive:true,force:true}))
  const db = new DatabaseSync(path)
  db.exec(`CREATE TABLE seats(id TEXT PRIMARY KEY,handle TEXT,hooks INTEGER,state TEXT,hookState TEXT,
    sessionId TEXT,promptId TEXT,fault TEXT,updatedAt INTEGER) STRICT;
    CREATE TABLE outbox(id INTEGER PRIMARY KEY,seatId TEXT,body TEXT,origin TEXT,dedupeKey TEXT,status TEXT,
    queuedAt INTEGER,sendAt INTEGER,updatedAt INTEGER,sessionId TEXT,promptId TEXT,turn INTEGER,reply TEXT,reason TEXT,
    UNIQUE(seatId,dedupeKey)) STRICT;
    INSERT INTO seats VALUES('a','{}',1,'idle','idle','sess',null,null,80);
    INSERT INTO outbox VALUES(7,'a','hi','null',null,'answered',10,20,30,'sess','p',1,'hello',null)`)
  db.close()
  for (let i=0;i<2;i++) {
    const s = openSeatStore(path)
    try {
      assert.equal(s.seat('a').stateSince,null); assert.equal(s.seat('a').updatedAt,80)
      assert.deepEqual(s.seat('a').subagents,[]); assert.equal(s.item(7).reply,'hello')
      assert.deepEqual(s.item(7).followUps,[]); assert.equal(s.seat('a').permission,null)
    } finally { s.close() }
  }
})
