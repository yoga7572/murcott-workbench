import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, symlinkSync, linkSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { fixture } from './bots-fixtures/catalog.mjs'

test('a role belongs only to the selected Claude home and survives a rename and reboot', t => {
  const f = fixture(t), bots = f.open()
  const first = bots.create({name:'Ada',roleSummary:'  Check exported reports.  '})
  const other = bots.create({name:'Bea'})
  const dir = bots.homes.pathOf(first.folderWorkspaceId), path = join(dir,'CLAUDE.md')
  assert.equal(readFileSync(path,'utf8'), '# Role\n\nCheck exported reports.\n')
  assert.equal(statSync(path).mode & 0o777,0o600)
  assert.ok(!existsSync(join(bots.homes.pathOf(other.folderWorkspaceId),'CLAUDE.md')))
  bots.update({botId:first.id,updates:{name:'Renamed',roleSummary:'核對金額'}})
  assert.deepEqual(readdirSync(dir),['CLAUDE.md'])
  f.close()
  const next = f.open()
  assert.equal(next.list().find(b=>b.id===first.id).roleSummary, '核對金額')
  assert.equal(readFileSync(path,'utf8'), '# Role\n\n核對金額\n')
  next.update({botId:first.id,updates:{roleSummary:''}})
  assert.equal(readFileSync(path,'utf8'), '# Role\n\n\n')
})

test('a role edit refuses externally written files, changed home folders and linked files', t => {
  const f = fixture(t), bots=f.open()
  for (const kind of ['manual','new','symbolic','hard','folder']) {
    const bot = bots.create({name:kind,...(kind==='new'?{}:{roleSummary:'Before'})})
    const dir = bots.homes.pathOf(bot.folderWorkspaceId), path=join(dir,'CLAUDE.md')
    const file = join(f.dir,kind)
    if (kind==='symbolic') {
      renameSync(path,file)
      symlinkSync(file,path)
    } else if (kind==='hard') linkSync(path,file)
    else if (kind==='folder') renameSync(dir,file)
    else writeFileSync(path,'Personal note')
    assert.throws(()=>bots.update({botId:bot.id,updates:{roleSummary:'Next'}}),{code:'role_conflict'})
    assert.deepEqual(bots.list().find(b=>b.id===bot.id),bot)
    if (['manual','new'].includes(kind)) assert.equal(readFileSync(path,'utf8'),'Personal note')
    if (['symbolic','hard'].includes(kind)) assert.equal(readFileSync(file,'utf8'),'# Role\n\nBefore\n')
  }
  for (const roleSummary of [5, 'two\nlines', 'a'.repeat(601)]) {
    assert.throws(()=>bots.create({name:'Other',roleSummary}),{code:'invalid_params'})
  }
  assert.throws(()=>bots.create({name:'Other',agent:'codex',roleSummary:'Hello'}),{code:'invalid_params'})
})
