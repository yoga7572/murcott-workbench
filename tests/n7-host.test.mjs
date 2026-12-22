import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDispatch } from '../core/dispatch/dispatch.mjs'
import { child,fixture,ok,ORIG,spec } from './n3-fixture.mjs'
import { fake,identity,lease,route,savedRepo,temp } from './n7-fixture.mjs'
import { ENV_PREFIX as E } from '../mods/workbench/product.mjs'

const cli=fileURLToPath(new URL('../core/dispatch/bin/murcott',import.meta.url))
test('real N3 deliver + actual seat CLI candidate/receipt; normal turn does not close ledger',async t=>{
  const root=temp(t),{tree}=savedRepo(root),r=route(root,tree),core=fake()
  const d=createDispatch({core,routes:[r],lease})
  const f=await fixture(t,{adapters:{deliver:d.deliver}})
  await f.seed();await f.dev()
  const packet={...spec(),worktree:tree.cwd,base:tree.base}
  const auth={socket:f.socket,token:f.owner}
  assert.throws(()=>d.handoff(identity,'d','dev',{...packet,base:'0'.repeat(40)},auth))
  const ack=await d.handoff(identity,'d','dev',packet,auth)
  assert.equal(ack.status,'accepted');assert.equal(ack.repeated,false)
  const before=await d.settled(identity,'d','dev'),raw=readFileSync(before.packet.path)
  assert.ok(before.turnOK);assert.equal(before.receipt,null);assert.equal(ack.bytes,raw.length)
  assert.ok(raw.includes(Buffer.from(ORIG)))
  assert.ok(!raw.includes(Buffer.from(core.env[E+'_TOKEN'])))
  assert.equal((await f.deliver('d','dev',packet)).repeated,true)
  assert.equal(core.calls.filter(([m])=>m==='terminal.send').length,1)
  const cmd=(id,args,input='')=>child(cli,args,{...f.env,...core.env,[E+'_EVENT_ID']:id},input,tree.cwd)
  const event=async(i,id)=>{
    assert.deepEqual(i,identity)
    return f.api('GET',f.base+'/events/'+encodeURIComponent(id))
  }
  await ok(cmd('c','candidate clean'.split(' ')))
  const {event:{command:c}}=await event(identity,'c')
  assert.equal(c.cand,tree.base);assert.match(c.text,/"dirty":false/)
  writeFileSync(join(tree.cwd,'source.txt'),'modified after handoff')
  const dirty=d.inspect(identity,'d','dev',c.cand)
  assert.equal(dirty.dirty,true);assert.equal(dirty.sameCleanCommit,false)
  await ok(cmd('ack',['receipt','--done'],'synthetic check: exit 0\n'))
  const final=await d.receipt(identity,'d','dev','ack',event)
  assert.equal(final.receipt.work,'DONE');assert.equal(final.receipt.machine,'local')
  assert.equal(final.stage,'已回执');assert.equal((await cmd('too-late',['say','hello'])).code,1)
})
test('real N3 unknown handoff is not replayed by a repeated HTTP request',async t=>{
  const root=temp(t),{tree}=savedRepo(root),r=route(root,tree),core=fake({drop:true})
  const d=createDispatch({core,routes:[r],lease}),f=await fixture(t,{adapters:{deliver:d.deliver}})
  await f.seed();await f.dev()
  const p={...spec(),worktree:tree.cwd,base:tree.base}
  await assert.rejects(f.deliver('d','dev',p),/502/)
  await assert.rejects(f.deliver('d','dev',p),/409/)
  assert.equal(core.calls.filter(([m])=>m==='terminal.send').length,1)
})
