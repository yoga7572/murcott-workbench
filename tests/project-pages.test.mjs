import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync, renameSync, realpathSync, unlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openSettings } from '../core/settings/store.mjs'
import { projectPages, windowPages, serveProjectPages } from '../core/project-links/window-pages.mjs'

function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'known-pages-')))
  const folder = name => { const path = join(root, name); mkdirSync(path); return path }
  const repo = folder('repo'), home = folder('pages'), other = folder('other'), link = join(repo, '.meta')
  const projects = { one: { id: 'one', path: repo, displayName:'Quay' }, remote: { path: repo, connectionId: 'elsewhere' } }
  const project = id => projects[id]
  let settings
  const restart = () => {
    settings?.close()
    settings = openSettings({ path: join(root, 'state.sqlite') })
    return projectPages({ project, settings })
  }
  t.after(() => { settings?.close(); rmSync(root, { recursive:true, force:true }) })
  symlinkSync('../pages',link)
  folder('pages/prd'); folder('pages/releases')
  const files = ['PRODUCT.md','prd/規格表.md','releases/0.1-進度板.md','README.md']
  for (const file of files) writeFileSync(join(home,file),'# '+file)
  return {root,repo,home,other,link,files,restart,projects,pages:restart(),settings}
}

test('only an explicit matching local folder pairs this project and its four read-only pages survive restart', t=>{
  const x=fixture(t)
  assert.equal(x.pages('one','state').status,'unpaired')
  assert.equal(x.pages('one','read','goals').text,undefined)
  assert.equal(x.pages('one','choose',x.other).status,'mismatch')
  assert.equal(x.pages('one','choose',x.home).status,'ready')
  assert.ok(!JSON.stringify(x.settings.wire()).includes(x.home))
  assert.ok(!JSON.stringify(x.settings.ui()).includes(x.home))
  const again=x.restart(), state=again('one','state')
  assert.deepEqual(state.pages.map(item=>item.file),x.files)
  for (const page of state.pages) assert.equal(again('one','read',page.id).text,'# '+page.file)
  assert.equal(again('remote','choose',x.home).status,'unavailable')
  assert.equal(again('absent','read','goals').text,undefined)
  assert.equal(again('one','forget').status,'unpaired')
  assert.equal(x.restart()('one','read','goals').text,undefined)
})

test('a changed target, a replaced directory and a new project identity need another explicit choice', t=>{
  const x=fixture(t)
  x.pages('one','choose',x.home)
  writeFileSync(join(x.other,'PRODUCT.md'),'different')
  unlinkSync(x.link);symlinkSync(x.other,x.link)
  assert.equal(x.pages('one','read','goals').status,'changed')
  assert.equal(x.pages('one','read','goals').text,undefined)
  x.pages('one','choose',x.other)
  renameSync(x.other,join(x.root,'former'));mkdirSync(x.other)
  writeFileSync(join(x.other,'PRODUCT.md'),'replacement')
  assert.equal(x.pages('one','state').status,'changed')
  x.pages('one','choose',x.other)
  renameSync(x.repo,join(x.root,'oldrepo'));mkdirSync(x.repo);symlinkSync(x.other,x.link)
  assert.equal(x.pages('one','read','goals').status,'changed')
})

test('a nested link is not a page or a project target and no general file lookup is offered', t=>{
  const x=fixture(t)
  x.pages('one','choose',x.home)
  renameSync(join(x.home,'prd'),join(x.other,'prd'))
  symlinkSync(join(x.other,'prd'),join(x.home,'prd'))
  unlinkSync(join(x.home,'README.md'));symlinkSync(join(x.home,'PRODUCT.md'),join(x.home,'README.md'))
  assert.deepEqual(x.pages('one','state').pages.map(p=>p.id),['goals','progress'])
  for(const name of ['criteria','index','README.md','../note.md','private.md'])assert.equal(x.pages('one','read',name).text,undefined)
  unlinkSync(x.link);symlinkSync(x.home,join(x.root,'shortcut'));symlinkSync('../shortcut',x.link)
  assert.equal(x.pages('one','choose',x.home).status,'mismatch')
})

test('only the window picker supplies a directory, cancellation keeps the selection and the host rejects unrelated sources',async t=>{
  const x=fixture(t)
  const pair=[new EventEmitter(),new EventEmitter()]
  pair.forEach((p,i)=>{p.send=(request,cb)=>{queueMicrotask(()=>pair[1-i].emit('message',request));cb?.()}})
  serveProjectPages(pair[1],x.pages)
  let picked=x.home,asks=0
  const api=windowPages(pair[0],async name=>{assert.equal(name,'Quay');asks++;return picked})
  const request=(action,extra={})=>api({environmentId:'murcott-local',project:'one',action,...extra})
  assert.equal((await request('choose',{environmentId:'remote'})).status,'unavailable')
  assert.equal((await request('choose',{path:x.home})).status,'unavailable')
  assert.equal(asks,0)
  assert.equal((await request('choose')).status,'ready')
  picked=null
  assert.equal((await request('choose')).status,'ready')
  assert.equal((await request('read',{page:'index'})).text,'# README.md')
  assert.equal(asks,2)
})
