import test from 'node:test'
import assert from 'node:assert/strict'
import { openTabBook } from '../core/pane/tabs.mjs'
import { Op, decodeFrame, encodeFrame, jsonFrame, readObject } from '../core/pane/frames.mjs'
import { REFUSED_TERMINAL_METHODS } from '../core/pane/unbuilt.mjs'
import { backend } from './pane-fixtures/backend.mjs'
import { mount } from './pane-fixtures/host.mjs'
import recorded from './pane-fixtures/wire.json' with { type:'json' }

// The recording host painted its tabs in a palette of its own. Here the page's colours are the only ones.
const tape=JSON.parse(JSON.stringify(recorded,(k,v)=>k === 'terminalTheme' ? undefined : v))

function shape(actual, recorded, path = '') {
  if (recorded === null) return assert.equal(actual,null,path)
  assert.equal(typeof actual, typeof recorded,path)
  if (Array.isArray(recorded)) {
    assert.ok(Array.isArray(actual),path); assert.equal(actual.length, recorded.length,path)
    return recorded.forEach((x,i) => shape(actual[i], x, path+'['+i+']'))
  }
  if (typeof recorded !== 'object') return
  assert.deepEqual(Object.keys(actual).sort(), Object.keys(recorded).sort(),path)
  for (const k of Object.keys(recorded)) shape(actual[k],recorded[k],path+'.'+k)
}
async function setup(t, line=502) {
  const terminals = backend(), tab=line === 502 ? tape[502].result.tab : tape[115].result.tabs[0]
  const ids = [tab.parentTabId,tab.leafId,tab.ptyId.split('@@').at(-1),tab.incarnationId,tab.terminal.slice(5)]
  let next=0
  const tabs=await openTabBook({path:':memory:', terminals, clock:()=>1, resolveCwd:()=>'/fixture',ids:()=>ids.shift() ?? 'id-'+ ++next})
  t.after(()=>tabs.close())
  return {tabs, terminals, h:mount(tabs,terminals)}
}

test('recording L477–518: empty worktree → create → updated → resolve → subscribe → empty snapshot → live output', async t => {
  const { h,terminals }=await setup(t)
  const w=h.sub(tape[477].method,tape[477].params), all=h.sub(tape[42].method,tape[42].params)
  shape(w.events[0],tape[490].result)
  assert.deepEqual(all.events[0],{type:'snapshots',snapshots:[]})
  const invoke = n=>h.call(tape[n].method,tape[n].params)
  shape(await invoke(483),tape[483].result); shape(await invoke(484),tape[484].result)
  const created=await invoke(502)
  shape(created,tape[502].result); shape(w.events.at(-1),tape[505].result)
  assert.equal(w.events.at(-1).tabs[0].terminal,created.tab.terminal)
  shape(await invoke(508),tape[508].result); shape(await invoke(509),tape[509].result)
  for (const n of [510,512]) {
    const v=await invoke(n), ref=structuredClone(tape[n].result)
    // Optional protocol fields: local host owns no client pages, and round-trips explicit null layout edits.
    ref.clientHostedPagesUnreconciled=false; ref.tabs[0].parentLayout.chatLeafId=null
    shape(v,ref); assert.equal(v.activeTabId,created.tab.id)
  }
  const mx=h.sub(tape[140].method,tape[140].params); shape(mx.events[0],tape[145].result)
  const sub=tape[515].result
  terminals.greeting='output after snapshot'
  await mx.send(jsonFrame(Op.Subscribe,0,{streamId:sub.streamId,terminal:sub.terminal,
    client:{id:'viewer',type:'desktop'},viewport:{cols:120,rows:40},capabilities:{ackOutput:1}}))
  shape(mx.events[1],{...sub,capabilities:{ackOutput:1}})
  assert.equal(mx.events[1].launchResult.ptyId,created.tab.ptyId)
  assert.deepEqual(mx.events.slice(2).map(b=>decodeFrame(b).opcode),[Op.SnapshotStart,Op.SnapshotChunk,Op.SnapshotEnd,Op.Output])
  assert.equal(readObject(decodeFrame(mx.events[2]).payload).seq,0)
  assert.equal(decodeFrame(mx.events[5]).payload.toString(),'output after snapshot')
  mx.abort(); mx.stop(); w.abort(); all.stop(); await Promise.resolve()
  assert.equal(terminals.attached[0].detaches,1); assert.deepEqual(terminals.killed,[])
})

test('existing-worktree tape calls use recorded IDs and typed observations; unavailable evidence is not invented', async t => {
  const {h,terminals}=await setup(t,115)
  await h.call('session.tabs.createTerminal',{...tape[115].params,title:'shell'})
  const invoke=n=>h.call(tape[n].method,tape[n].params)
  shape(await invoke(112),tape[112].result); shape(await invoke(115),tape[115].result)
  shape(await invoke(135),tape[135].result); shape(await invoke(138),tape[138].result)
  const ref=structuredClone(tape[139].result);ref.tabs[0].parentLayout.chatLeafId=null
  shape(await invoke(139),ref)
  const evidence = tape[174].result.process.foregroundProcessEvidence
  terminals.inspect=async()=>({alive:true,foreground:null,hasChildProcesses:false,foregroundProcessEvidence:evidence})
  shape(await invoke(174),tape[174].result)
  terminals.inspect=async()=>({alive:true,foreground:null})
  assert.equal((await invoke(174)).process.foregroundProcessEvidence,undefined)
  await assert.rejects(h.call('terminal.inspectProcess',{...tape[174].params,expectedIncarnationId:'old'}),{code:'terminal_handle_stale'})
})

test('all named methods/streams; unary send/resize routes to viewer; no stream fallback releases, explicit close kills', async t => {
  const {h,terminals}=await setup(t)
  assert.deepEqual([...h.methods.keys()].filter(m=>!REFUSED_TERMINAL_METHODS.includes(m)).sort(),['session.tabs.list','session.tabs.createTerminal','session.tabs.activate','session.tabs.updatePaneLayout','session.tabs.close',
    'session.tabs.closeLifecycle','session.tabs.move','session.tabs.movePaneToNewTab','session.tabs.setTabProps','session.tabs.reopenClosed','session.tabs.listAll',
    'terminal.resolvePane','terminal.recoverPane','terminal.close','terminal.split','terminal.send','terminal.updateViewport','terminal.inspectProcess','terminal.setViewerColors',
    'terminal.rename','terminal.focus','terminal.list','terminal.show','terminal.isRunningAgent','terminal.agentStatus','terminal.stop','terminal.stopExact','terminal.clearBuffer','terminal.resetInputModes','worktree.activate'].sort())
  assert.deepEqual([...h.streams.keys()].sort(),['terminal.multiplex','session.tabs.subscribeAll','session.tabs.subscribe'].sort())
  const {tab}=await h.call('session.tabs.createTerminal',tape[502].params)
  const p={terminal:tab.terminal,client:{type:'desktop',id:'x'}}
  assert.deepEqual(await h.call('terminal.recoverPane',{...tape[509].params,expectedTerminal:p.terminal}),
    await h.call('terminal.resolvePane',tape[509].params))
  await assert.rejects(h.call('terminal.recoverPane',{...tape[509].params,expectedTerminal:'stale'}),{code:'terminal_handle_stale'})
  const mx=h.sub('terminal.multiplex',{})
  await mx.send(jsonFrame(Op.Subscribe,0,{...p,streamId:3}))
  assert.deepEqual(await h.call('terminal.send',{...p,text:'中',enter:true}), {send:{handle:p.terminal,accepted:true,bytesWritten:4}})
  assert.equal(terminals.attached[0].writes[0].toString(),'中\r')
  assert.deepEqual(await h.call('terminal.updateViewport',{...p,viewport:{cols:77,rows:22}}),{updated:true,applied:true})
  assert.equal(decodeFrame(mx.events.at(-1)).opcode, Op.Resized)
  assert.deepEqual(await h.call('terminal.setViewerColors',{}),{applied:false})
  await mx.send(encodeFrame({opcode:Op.Unsubscribe,streamId:3}))
  await h.call('terminal.send',{...p,text:'next'})
  assert.equal(terminals.attached[1].detaches,1)
  assert.equal(terminals.attached[1].writes[0].toString(),'next')
  assert.deepEqual(terminals.killed,[])
  await h.call('terminal.close',p)
  assert.equal(terminals.killed.length,1)
  assert.equal((await h.call('session.tabs.list',tape[512].params)).tabs.length,0)
  mx.stop()
})

test('window closes during echo input then reopens to same handle, current line and continued input; tab close ends it', async t => {
  const {createEchoTerminals}=await import('../core/pane/echo-terminals.mjs')
  const terminals=createEchoTerminals(), tabs=await openTabBook({path:':memory:',terminals,resolveCwd:()=>'/fixture'})
  t.after(()=>tabs.close())
  const host=mount(tabs, terminals), worktree='id:test::/tab'
  const {tab}=await host.call('session.tabs.createTerminal',{worktree})
  async function open() {
    const mx=host.sub('terminal.multiplex',{})
    await mx.send(jsonFrame(Op.Subscribe,0,{streamId:1,terminal:tab.terminal}))
    return mx
  }
  const first=await open()
  await first.send(encodeFrame({opcode:Op.Input,streamId:1,payload:Buffer.from('draft')}))
  assert.equal(decodeFrame(first.events.at(-1)).payload.toString(),'draft')
  first.abort()
  const second=await open()
  assert.equal(second.events[1].terminal,tab.terminal)
  assert.match(decodeFrame(second.events.at(-1)).payload.toString(),/> draft$/)
  await second.send(encodeFrame({opcode:Op.Input,streamId:1,payload:Buffer.from('!')}))
  assert.equal(decodeFrame(second.events.at(-1)).payload.toString(),'!')
  await host.call('session.tabs.close',{worktree,tabId:tab.id})
  assert.deepEqual(second.events.at(-1),{type:'end',streamId:1,verdict:'exited'})
  assert.equal((await host.call('session.tabs.list',{worktree})).tabs.length,0)
  second.stop()
})
