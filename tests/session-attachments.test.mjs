import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,readFileSync,rmSync,statSync,symlinkSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAttachments } from '../core/session/attachments.mjs'
import { harness,sendRequest } from './session-fixtures/harness.mjs'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==','base64')
function setup(t) {
  const root = mkdtempSync(join(tmpdir(),'attach me ')), methods = new Map(), timers = []
  t.after(() => rmSync(root,{recursive:true,force:true}))
  const a = openAttachments(root,{after:(_ms,fn) => { timers.push(fn); return () => { timers.splice(timers.indexOf(fn),1) } }})
  a.register({method:(n,f) => methods.set(n,f)})
  return {a,root,timers,call:(n,p) => methods.get(n)(p)}
}
const said = re => ({code:'invalid_argument',message:re})

test('貼上的圖片分塊送到狀態夾；順序錯、沒送完、不是圖片都說明原因',t => {
  const {call,root} = setup(t), text = PNG.toString('base64')
  const begin = n => call('clipboard.startImageUpload',{expectedBase64Length:n,connectionId:null,fileName:'我的 圖"檔.bmp'}).uploadId
  let id = begin(text.length)
  assert.equal(call('clipboard.appendImageUploadChunk',{uploadId:id,offset:0,contentBase64:text.slice(0,8)}).receivedBase64Length,8)
  assert.throws(() => call('clipboard.appendImageUploadChunk',{uploadId:id,offset:0,contentBase64:'AAAA'}),said(/out of order/))
  call('clipboard.appendImageUploadChunk',{uploadId:id,offset:8,contentBase64:text.slice(8)})
  const path = call('clipboard.commitImageUpload',{uploadId:id})
  assert.ok(path.startsWith(root)); assert.match(path,/\/我的-圖-檔\.png$/); assert.deepEqual(readFileSync(path),PNG); assert.equal(statSync(path).mode & 0o777,0o600)
  assert.throws(() => call('clipboard.commitImageUpload',{uploadId:id}),said(/is over/))
  id = begin(8); assert.throws(() => call('clipboard.commitImageUpload',{uploadId:id}),said(/not arrive whole/))
  assert.throws(() => call('clipboard.saveImageAsTempFile',{contentBase64:Buffer.from('hello').toString('base64')}),said(/Only PNG/))
  assert.throws(() => call('clipboard.startImageUpload',{expectedBase64Length:4,connectionId:'ssh'}),said(/other computers/))
})

test('同時最多八件，放著不動的會放掉',t => {
  const {call,timers} = setup(t), start = () => call('agentSessionAttachment.uploadStart',{sessionId:'s',name:'a',byteLength:1})
  for (let i = 0; i < 8; i++) start()
  assert.throws(start,said(/Too many/)); timers.shift()(); start()
  call('agentSessionAttachment.uploadAbort',{uploadId:'none'})
})

test('附件只讀得到自己夾裡的檔：外面的、連結的、跳出去的都不行',t => {
  const {a,call,root} = setup(t), {uploadId} = call('agentSessionAttachment.uploadStart',{sessionId:'s',name:'../../x.png',byteLength:PNG.length})
  call('agentSessionAttachment.uploadAppend',{uploadId,offset:0,contentBase64:PNG.toString('base64')})
  const {path,name,byteLength} = call('agentSessionAttachment.uploadCommit',{uploadId})
  assert.deepEqual([name,byteLength],['x.png',PNG.length]); assert.ok(a.holds(path))
  assert.deepEqual(call('agentSessionAttachment.read',{path}),{content:PNG.toString('base64'),isBinary:true,isImage:true,mimeType:'image/png'})
  const outside = join(root,'secret'), link = join(path,'..','link.png'); writeFileSync(outside,'x'); symlinkSync(outside,link)
  for (const p of [outside,link,path+'/../link.png',join(path,'..')]) { assert.ok(!a.holds(p)); assert.throws(() => call('agentSessionAttachment.read',{path:p}),said(/not among/)) }
})

test('帶圖的訊息以 CLI 認得的 @"路徑" 送進終端，收據對得上，聊天顯示圖片；夾外的圖不送',async t => {
  const h = harness(t), {a,call} = setup(t); h.j.close(); h.options.attachments = a; h.open()
  await h.hook('SessionStart')
  const path = call('clipboard.saveImageAsTempFile',{contentBase64:PNG.toString('base64')}), id = 'session-a'
  assert.equal(h.j.options({sessionId:id}).acceptsImages,true)
  const fence = () => h.j.history({sessionId:id,direction:'tail'}).page.fence
  const send = (op,blocks) => h.j.send(sendRequest(id,op,fence(),'',{body:{kind:'message',role:'user',blocks}}))
  const bad = send('no',[{type:'image-ref',path:'/etc/hosts'}]); assert.equal(bad.ok,false); assert.match(JSON.stringify(bad),/附件夾/)
  assert.ok(send('one',[{type:'image-ref',path},{type:'text',text:'what color'}]).ok); await h.x.tick()
  assert.equal(h.x.sent[0].text,`@"${path}"\nwhat color`)
  await h.hook('UserPromptSubmit',{prompt_id:'p',prompt:h.x.sent[0].text})
  const page = h.j.history({sessionId:id,direction:'tail'}).page
  assert.deepEqual(page.items[0].body.blocks,[{type:'image-ref',path},{type:'text',text:'what color'}])
  assert.equal(page.submissions.at(-1).dispatchState,'accepted')
  // Nothing after the path: the space closes the list of files the CLI shows for `@`.
  assert.equal(a.join([path],''),`@"${path}" `); assert.deepEqual(a.split(`@"${path}"`),{images:[path],rest:''})
  assert.deepEqual(a.split('@"/etc/hosts" hi'),{images:[],rest:'@"/etc/hosts" hi'})
})
