import test from 'node:test'
import assert from 'node:assert/strict'
import { createEchoTerminals } from '../core/pane/echo-terminals.mjs'

test('echo takes no process: welcome, Unicode typing, grapheme erase, Enter/CRLF, echo dimensions, reattach live line',async()=>{
  const t=createEchoTerminals({ids:()=>'h',welcome:'Welcome!',prompt:'$ '})
  const opts={cwd:'/fixture',cols:80,rows:24,labels:{pane:'one'}}
  const {handle}=await t.create(opts), attach=async()=>{
    const io=await t.attach(handle,{...opts,history:true}), data=[], closed=[]
    io.onClose(e=>closed.push(e)); io.onData(b=>data.push(Buffer.from(b).toString()))
    return {io,data,closed}
  }
  const a=await attach()
  assert.deepEqual(a.data,['Welcome!\r\n$ '])
  a.io.write(Buffer.from('漢😀')); a.io.write(Buffer.from('\x7f'))
  assert.deepEqual(a.data.slice(-2),['漢😀','\r\x1b[2K$ 漢'])
  a.io.write(Buffer.from('\r')); a.io.write(Buffer.from('\nnext'))
  assert.deepEqual(a.data.slice(-2),['\r\n$ ','next'])
  a.io.resize(100,35); assert.equal(a.data.at(-1),'\r\n100 × 35\r\n$ next')
  a.io.detach()
  assert.deepEqual(a.closed,[{reason:'detached'}]); assert.equal((await t.inspect(handle)).alive,true)
  const b=await attach(); assert.equal(b.data[0],'Welcome!\r\n$ next')
  b.io.writeAutomatic(Buffer.from('DONT PRINT')); assert.equal(b.data.length,1)
  await t.kill(handle); assert.deepEqual(b.closed,[{reason:'ended',exitCode:0}])
  assert.deepEqual(await t.list(),[]); await assert.rejects(t.attach(handle,opts),{code:'no_connected_pty'})
})
