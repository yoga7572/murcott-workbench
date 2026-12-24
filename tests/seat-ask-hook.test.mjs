import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { attend, readSpool, writeAnswer, writeHookSettings } from '../core/seat/hooks.mjs'

const event = { session_id:'s', hook_event_name:'PermissionRequest', tool_name:'Bash', tool_input:{ command:'touch 一' } }
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'seat-ask-')), spool = join(root, 'in')
  const made = writeHookSettings({ dir:join(root, 'hooks'), spool, seat:'a' }), running = new Set()
  t.after(() => { for (const p of running) p.kill('SIGKILL'); rmSync(root, { recursive:true, force:true }) })
  function ask(e = event) {
    const p = spawn('/bin/sh', [made.askPath], { env:made.env, stdio:['pipe','pipe','pipe'] }), out = { text:'', err:'' }
    running.add(p)
    p.stdout.on('data', d => { out.text += d }); p.stderr.on('data', d => { out.err += d })
    out.done = new Promise(r => p.on('close', (code, signal) => { running.delete(p); r({ code, signal }) }))
    out.process = p
    p.stdin.end(JSON.stringify(e))
    return out
  }
  async function envelope() {
    for (;;) {
      const { events } = readSpool(spool)
      if (events.length) return events[0]
      await new Promise(r => setTimeout(r, 25))
    }
  }
  return { root, spool, ask, envelope, ...made }
}
const still = async p => { await new Promise(r => setTimeout(r, 400)); return p.exitCode === null && p.signalCode === null }

test('許可 hook 先報到再等人；印出答案檔的原字後刪掉它', async t => {
  const f = fixture(t), leave = attend(f.spool), p = f.ask(), row = await f.envelope()
  assert.equal(row.seat, 'a'); assert.deepEqual(row.event, event); assert.match(row.ask, /^[0-9a-f-]{36}$/)
  assert.equal(await still(p.process), true); assert.equal(p.text, '')
  const text = '{"hookSpecificOutput":{"decision":{"behavior":"allow"}}}'
  writeAnswer(f.spool, row.ask, text)
  assert.deepEqual(await p.done, { code:0, signal:null })
  assert.equal(p.text, text); assert.equal(p.err, ''); assert.deepEqual(readdirSync(join(f.spool, 'answers')), [])
  leave()
})
test('兩個許可同時等，各拿各的答案；空答案檔就是交還終端', async t => {
  const f = fixture(t); attend(f.spool)
  const one = f.ask(), first = await f.envelope(), two = f.ask(), second = await f.envelope()
  writeAnswer(f.spool, second.ask, ''); assert.deepEqual(await two.done, { code:0, signal:null }); assert.equal(two.text, '')
  assert.equal(await still(one.process), true)
  writeAnswer(f.spool, first.ask, 'x'); await one.done; assert.equal(one.text, 'x')
})
test('主機不在、換了一個、走了、或是計畫卡，都不等：什麼也不印，CLI 照自己的詢問', async t => {
  const f = fixture(t)
  const alone = f.ask(); assert.equal((await alone.done).code, 0); assert.equal((await f.envelope()).ask, undefined)
  writeFileSync(join(f.spool, 'host.pid'), '999999999 gone')
  const dead = f.ask(); await dead.done; assert.equal((await f.envelope()).ask, undefined)
  const leave = attend(f.spool)
  const plan = f.ask({ ...event, tool_name:'ExitPlanMode' }); await plan.done; assert.equal((await f.envelope()).ask, undefined)
  const left = f.ask(); assert.ok((await f.envelope()).ask); leave(); assert.equal((await left.done).code, 0)
  assert.equal(existsSync(join(f.spool, 'host.pid')), false)
  attend(f.spool); const moved = f.ask(); assert.ok((await f.envelope()).ask)
  attend(f.spool); assert.equal((await moved.done).code, 0)
  for (const p of [alone, dead, plan, left, moved]) assert.equal(p.text + p.err, '')
})
test('CLI 用 SIGTERM 收掉它時安靜離開；只有許可事件會等，等一小時', async t => {
  const f = fixture(t); attend(f.spool)
  const p = f.ask(); await f.envelope(); p.process.kill('SIGTERM'); await p.done; assert.equal(p.text + p.err, '')
  const { hooks } = JSON.parse(readFileSync(f.settingsPath))
  assert.equal(hooks.PermissionRequest[0].hooks[0].timeout, 3600)
  assert.match(hooks.PermissionRequest[0].hooks[0].command, /seat-ask\.sh/)
  for (const [name, [entry]] of Object.entries(hooks)) if (name !== 'PermissionRequest') {
    assert.match(entry.hooks[0].command, /seat-hook\.sh/); assert.equal(entry.hooks[0].timeout, undefined)
  }
  assert.ok(hooks.Interrupt)
})
