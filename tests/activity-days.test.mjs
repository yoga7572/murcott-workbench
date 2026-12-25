import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync } from 'node:zlib'
import { createActivity } from '../core/ui/activity.mjs'

const at = (day,h = 12) => new Date(2025,0,day,h,0,0).getTime()
const pad = n => String(n).padStart(2,'0')
function harness(t) {
  const base = fs.realpathSync(fs.mkdtempSync(join(tmpdir(),'activity-days-')))
  const cwd = join(base,'checkout'); fs.mkdirSync(cwd)
  const homes = { codex:join(base,'logs') }
  let now = at(20), seq = 0, stamp = 1700000000
  const api = createActivity({ homes, clock:() => now })
  const calls = new Map(), rejected = new Set(), realList = fs.readdirSync
  const listing = t.mock.method(fs,'readdirSync',(path,...args) => {
    calls.set(path,(calls.get(path) ?? 0) + 1)
    if (rejected.delete(path)) throw new Error('fixture read failed')
    return realList(path,...args)
  })
  syncBuiltinESMExports()
  t.after(() => { listing.mock.restore(); syncBuiltinESMExports(); fs.rmSync(base,{ recursive:true,force:true }) })
  const dir = day => {
    const d = new Date(at(day))
    return join(homes.codex,String(d.getFullYear()),pad(d.getMonth()+1),pad(d.getDate()))
  }
  const touch = d => fs.utimesSync(d,++stamp,stamp)
  function write(day,label) {
    const folder = dir(day); fs.mkdirSync(folder,{ recursive:true })
    const d = new Date(at(day)), date = [d.getFullYear(),pad(d.getMonth()+1),pad(d.getDate())].join('-')
    const file = join(folder,'rollout-' + date + 'T12-00-00-' + label + '.jsonl')
    const content = [{ type:'session_meta',payload:{ id:label,cwd,timestamp:at(day) } },
      { type:'event_msg',payload:{ type:'agent_message',message:label } }].map(JSON.stringify).join('\n')+'\n'
    fs.writeFileSync(file,content); touch(folder)
    return file
  }
  const read = (opened,ref = 'task-' + ++seq) => api.read({ kind:'codex', ref,cwd,opened },null,false)
  return { base, homes, dir, write, read, touch, api, rejected,
    time:v => { now = v }, count:p => calls.get(p) ?? 0 }
}
const words = page => page.items.map(i => i.text).sort()

test('warm old days are not listed again; yesterday, today and tomorrow always are', async t => {
  const x = harness(t), old = x.dir(5)
  x.write(5,'older')
  for (const d of [19,20,21]) fs.mkdirSync(x.dir(d),{ recursive:true })
  assert.deepEqual(words(await x.read(at(3),'a')),['older'])
  await x.api.poll(); await x.read(at(6),'b')
  assert.equal(x.count(old),1)
  for (const d of [19,20,21]) assert.equal(x.count(x.dir(d)),3)
  assert.deepEqual(words(await x.read(at(6))),[])
})

test('a missing old day can appear, change, compress, lose a file and disappear', async t => {
  const x = harness(t), when = at(2), d = x.dir(5)
  assert.deepEqual(words(await x.read(when)),[])
  const a = x.write(5,'first')
  assert.deepEqual(words(await x.read(when)),['first'])
  const b = x.write(5,'second')
  assert.deepEqual(words(await x.read(when)),['first','second'])
  fs.writeFileSync(a+'.zst',zstdCompressSync(fs.readFileSync(a))); fs.unlinkSync(a); x.touch(d)
  const before = x.count(d)
  assert.deepEqual(words(await x.read(when)),['first','second'])
  assert.equal(x.count(d),before+1)
  fs.unlinkSync(b); x.touch(d)
  assert.deepEqual(words(await x.read(when)),['first'])
  fs.rmSync(d,{ recursive:true })
  assert.equal((await x.read(when)).found,false)
  x.write(5,'new-day'); assert.deepEqual(words(await x.read(when)),['new-day'])
})

test('a replacement directory with unchanged mtime is distinguished by its inode', async t => {
  const x = harness(t), d = x.dir(5), when = at(1)
  x.write(5,'before'); fs.utimesSync(d,1700000000,1700000000)
  assert.deepEqual(words(await x.read(when)),['before'])
  const prev = fs.statSync(d)
  fs.renameSync(d,d+'-saved'); x.write(5,'after'); fs.utimesSync(d,1700000000,1700000000)
  const next = fs.statSync(d)
  assert.notEqual(prev.ino,next.ino); assert.equal(prev.mtimeMs,next.mtimeMs)
  assert.deepEqual(words(await x.read(when)),['after'])
})

test('midnight moves the hot window by a local calendar day even when opened later in the day', async t => {
  const x = harness(t), opened = at(16,23)
  x.write(19,'near'); x.time(at(20,1))
  await x.read(opened,'follow'); const old = x.count(x.dir(19))
  assert.equal(x.count(x.dir(21)),1)
  x.time(at(21,0)); await x.api.poll(); const firstCold = x.count(x.dir(19))
  await x.api.poll()
  assert.equal(firstCold,old+1); assert.equal(x.count(x.dir(19)),firstCold)
  assert.equal(x.count(x.dir(22)),2)
})

test('one day listing is shared but the opening time is filtered per task in either order', async t => {
  const x = harness(t), d = x.dir(5)
  x.write(5,'before'); x.write(6,'after')
  assert.deepEqual(words(await x.read(at(5,18))),['after'])
  assert.deepEqual(words(await x.read(at(5,1))),['after','before'])
  assert.equal(x.count(d),1)
})

test('transient readdir failure does not cache a false empty result', async t => {
  const x = harness(t), d = x.dir(5); x.write(5,'can-retry'); x.rejected.add(d)
  assert.equal((await x.read(at(1))).found,false)
  assert.deepEqual(words(await x.read(at(1))),['can-retry'])
  await x.read(at(1)); assert.equal(x.count(d),2)
})

test('cache keys distinguish roots and the total directory cache is bounded', async t => {
  const x = harness(t), first = x.homes.codex, old = x.dir(-27)
  for (let i = 0; i < 4; i++) {
    x.homes.codex = i === 0 ? first : join(x.base,'root-' + i)
    for (let day = -39; day < 18; day++) fs.mkdirSync(x.dir(day),{ recursive:true })
    x.write(-27,'entry-' + i)
    assert.deepEqual(words(await x.read(at(-40))),['entry-' + i])
  }
  x.homes.codex = first
  assert.deepEqual(words(await x.read(at(-40))),['entry-0'])
  assert.equal(x.count(old),2)
  await x.read(at(-40)); assert.equal(x.count(old),2)
})
