import assert from 'node:assert/strict'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { zstdCompressSync, createZstdCompress } from 'node:zlib'
import { randomBytes } from 'node:crypto'
import { Readable } from 'node:stream'
import test from 'node:test'
import { openEarlier } from '../core/agent/earlier.mjs'

const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0')
const filename=n=>'rollout-2026-01-02T03-04-05-'+id(n)+'.jsonl'
const stamp='2026-01-02T03:04:05.000Z'
const later='2026-01-03T03:04:05.000Z'
const line=(type,payload,timestamp=stamp)=>JSON.stringify({timestamp,type,payload})+'\n'
const meta=(n,cwd,extra={})=>line('session_meta',{id:id(n),cwd,source:'cli',history_mode:'paginated',timestamp:stamp,...extra})
const say=(text,role='UserMessage',timestamp=stamp)=>line('event_msg',{type:'item_completed',item:{type:role,content:[{type:'text',text}]}},timestamp)
const noise=n=>line('compacted',{message:'x'.repeat(n)})
const limit='Only part of the Codex history could be scanned.'
const partial='Some Codex history records could not be read.'
const rows=result=>({sessions:result.sessions,issues:result.issues})
const messages=result=>result.issues.map(i=>i.message)
const names=result=>result.sessions.map(s=>s.title).sort()
const titles=n=>Array.from({length:n},(_,i)=>'question '+(i+1)).sort()
async function setup(t,codexLimits,gate) {
  const home=await fs.realpath(await fs.mkdtemp(join(tmpdir(),'mur-codex-memory-')))
  t.after(()=>fs.rm(home,{recursive:true,force:true}))
  const root=join(home,'project'), other=join(home,'other'), codexHome=join(home,'.codex')
  const dir=join(codexHome,'sessions','2026','01','02')
  await Promise.all([fs.mkdir(root),fs.mkdir(other),fs.mkdir(dir,{recursive:true})])
  const places=[{root,id:'project'}],opened=[]
  let bytes=0
  const io={...fs,async open(file,...args) {
    opened.push(file)
    const fd=await fs.open(file,...args)
    return {stat:()=>fd.stat(),close:()=>fd.close(),async read(...args) {
      if(gate) await gate(file)
      const result=await fd.read(...args);bytes+=result.bytesRead;return result
    }}
  }}
  const fresh=()=>{
    const history=openEarlier({places:()=>places,env:{HOME:home},io,codexLimits})
    t.after(()=>history.close())
    return history
  }
  const history=fresh()
  const path=(n,d=dir)=>join(d,filename(n))
  const write=async(n,body,d=dir)=>{const p=path(n,d);await fs.writeFile(p,body);return p}
  const measure=()=>({opened:opened.length,bytes})
  const delta=previous=>({opened:opened.length-previous.opened,bytes:bytes-previous.bytes})
  async function list(label,h=history) {
    const previous=measure(), result=await h.list(), cost=delta(previous)
    console.log(label,JSON.stringify(cost))
    return {result,cost}
  }
  return {home,root,other,codexHome,dir,places,history,fresh,path,write,measure,delta,list}
}



async function streamed(text) {
  const stream=Readable.from([text]).pipe(createZstdCompress())
  const chunks=[]
  for await(const chunk of stream) chunks.push(chunk)
  return Buffer.concat(chunks)
}
const MB=1024*1024
// Count the decoded bytes actually yielded by the decoder's async iterator.
const decoder=(await import('node:zlib')).createZstdDecompress()
const proto=Object.getPrototypeOf(decoder)
decoder.destroy()
const iterator=proto[Symbol.asyncIterator]
let decoded=0
proto[Symbol.asyncIterator]=async function*() {
  for await(const block of {[Symbol.asyncIterator]:()=>iterator.call(this)}) {decoded+=block.length;yield block}
}
test.after(()=>{delete proto[Symbol.asyncIterator]})
test('known and unknown sizes return the first speech with bounded decoded budget',async t=>{
  const f=await setup(t,{decoded:2*MB})
  f.history.selectCodexHome(f.codexHome)
  for(const n of [1,2]) {
    const body=meta(n,f.root)+say('first '+n)+noise(MB).repeat(21)+say('later','AgentMessage')
    const packed=n===1 ? zstdCompressSync(body) : await streamed(body)
    await fs.writeFile(f.path(n)+'.zst',packed)
  }
  // A frame of unknown size and small stored size must reach 16MB to detect
  // expansion, whereas the known frame is able to stop before 2MB.
  const a=await f.list('packed tight budget')
  assert.deepEqual(names(a.result),[]) // newest unknown frame exhausts budget
  assert.ok(messages(a.result).includes(limit))
  await fs.unlink(f.path(2)+'.zst')
  decoded=0
  const b=await f.list('packed known early')
  console.log('known decoded',decoded)
  assert.ok(decoded<2*MB)
  assert.deepEqual(names(b.result),['first 1'])
  assert.deepEqual(b.result.issues,[])
  const r=b.result.sessions[0]
  assert.equal(r.previewMessages.length,1)
  assert.equal(r.messageCount,0)
  assert.equal(r.previewMessagesTruncated,true)
  assert.equal(r.updatedAt,r.modifiedAt)
  assert.deepEqual((await f.list('packed cached')).cost,{opened:0,bytes:0})
})
test('unknown expanded size, late opening, missing opening, and early file time',async t=>{
  const f=await setup(t)
  f.history.selectCodexHome(f.codexHome)
  await fs.writeFile(f.path(1)+'.zst',await streamed(meta(1,f.root)+say('unknown')+noise(MB).repeat(20)))
  await fs.writeFile(f.path(2)+'.zst',zstdCompressSync(meta(2,f.root)+noise(MB).repeat(7)+say('late')+noise(MB).repeat(15)))
  await fs.writeFile(f.path(3)+'.zst',zstdCompressSync(meta(3,f.root)+noise(MB).repeat(17)+say('too late')))
  await fs.utimes(f.path(2)+'.zst',100,100)
  decoded=0
  const a=await f.list('expanded packed')
  console.log('unknown + late + silent decoded',decoded)
  assert.ok(decoded<40*MB)
  assert.deepEqual(names(a.result),['late','unknown'])
  assert.deepEqual(messages(a.result),[limit])
  assert.equal(a.result.sessions.find(r=>r.title==='late').updatedAt,stamp)
  assert.equal(a.result.sessions.find(r=>r.title==='late').previewMessages.length,1)
  assert.deepEqual((await f.list('expanded packed cached')).cost,{opened:0,bytes:0})
})
test('large stored frame can be listed without reading all compressed bytes',async t=>{
  const f=await setup(t,{decoded:2*MB,bytes:2*MB})
  f.history.selectCodexHome(f.codexHome)
  const body=meta(1,f.root)+say('large stored')+Array.from({length:24},()=>line('compacted',{message:randomBytes(MB).toString('base64')})).join('')
  const packed=zstdCompressSync(body)
  assert.ok(packed.length>16*MB)
  await fs.writeFile(f.path(1)+'.zst',packed)
  decoded=0
  const a=await f.list('stored packed early')
  console.log('stored decoded',decoded)
  assert.ok(decoded<2*MB)
  assert.deepEqual(names(a.result),['large stored'])
  assert.deepEqual(a.result.issues,[])
  assert.ok(a.cost.bytes<2*MB)
})

test('packed predecessor and packed newest use decoded cuts and latest file time',async t=>{
  const f=await setup(t)
  f.history.selectCodexHome(f.codexHome)
  const old=meta(1,f.root)+say('packed first')
  await fs.writeFile(f.path(1)+'.zst',zstdCompressSync(old+noise(MB).repeat(21)+say('discarded')))
  const name=join(f.dir,'rollout-2026-01-02T03-04-06-'+id(1)+'_'+id(2)+'.jsonl.zst')
  const body=meta(1,f.root,{history_base:{thread_id:id(1),end_byte_offset:Buffer.byteLength(old),end_ordinal_exclusive:2}})+say('new packed')+noise(MB).repeat(21)
  await fs.writeFile(name,zstdCompressSync(body))
  const a=await f.list('packed chain')
  assert.deepEqual(names(a.result),['packed first'])
  assert.equal(a.result.sessions[0].modifiedAt,(await fs.stat(name)).mtime.toISOString())
  assert.deepEqual(a.result.issues,[])
  assert.deepEqual(a.result.sessions[0].previewMessages.map(m=>m.text),['packed first','new packed'])
  assert.equal(a.result.sessions[0].updatedAt,a.result.sessions[0].modifiedAt)
  const b=await f.history.searchSources(null,['codex'],true)
  assert.deepEqual(b.found[0].turns.map(m=>m.text),['packed first','new packed'])
})
test('an understated size does not allow reading beyond the decoded frame cap',async t=>{
  const f=await setup(t)
  f.history.selectCodexHome(f.codexHome)
  const packed=zstdCompressSync(meta(1,f.root)+noise(MB).repeat(20)+say('beyond cap'))
  // Four-byte content size in a single-segment frame: deliberately understate it.
  const descriptor=packed[4]
  assert.equal(descriptor>>6,2)
  const at=5+(descriptor&32 ? 0 : 1)+[0,1,2,4][descriptor&3]
  packed.writeUInt32LE(8*MB,at)
  await fs.writeFile(f.path(1)+'.zst',packed)
  decoded=0
  const a=await f.list('lying frame')
  console.log('lying frame decoded',decoded)
  assert.deepEqual(names(a.result),[])
  assert.ok(a.result.issues.length)
  assert.ok(decoded<=16*MB)
})
