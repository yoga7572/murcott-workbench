import test from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { existsSync, mkdirSync, lstatSync, writeFileSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmdirSync, symlinkSync } from 'node:fs'
import { fixture } from './bots-fixtures/catalog.mjs'

test('directories are private; labels and disk reservations collide independently across kinds', t => {
  const f = fixture(t), b = f.open(), root = realpathSync(f.homesRoot)
  assert.deepEqual(b.groups(),[]); assert.equal(lstatSync(root).mode & 0o777,0o700)
  mkdirSync(join(root,'alpha'))
  const a = b.create({name:'Alpha'}), z = b.create({name:'Group Alpha'})
  const g = b.homes.create({groupId:'g',name:'Alpha'})
  assert.equal(a.folder,'alpha-2'); assert.equal(z.folder,'group-alpha'); assert.equal(g.folder,'group-alpha-2')
  const [group] = b.groups()
  assert.equal(group.name,'Bots'); assert.equal(group.parentPath,root); assert.equal(group.createdFrom,'manual')
  assert.equal(b.folders().length,3)
  for (const row of b.folders()) {
    assert.equal(row.projectGroupId,group.id); assert.equal(dirname(row.folderPath),root)
    assert.equal(b.homes.pathOf(row.id),row.folderPath); assert.deepEqual(readdirSync(row.folderPath),[])
    assert.equal(lstatSync(row.folderPath).mode & 0o777,0o700)
  }
  assert.throws(() => b.homes.remove(a.folderWorkspaceId),{code:'not_supported'})
  assert.ok(b.homes.pathOf(a.folderWorkspaceId))
})
test('untrusted labels yield direct nonhidden children or fail without allocating', t => {
  const f = fixture(t), b = f.open(), outsideBefore = readdirSync(f.dir), root = realpathSync(f.homesRoot)
  let i = 0
  for (const name of ['../x','/etc','.hidden','nul\0byte','   ','x'.repeat(1000),'🐻🍇']) {
    for (const kind of ['bot','room']) {
      const before = b.folders()
      const make = () => kind === 'bot' ? b.create({name}) : b.homes.create({name,groupId:'group'+ ++i})
      if (name.includes('\0') || name.length > 64 || (kind === 'room' && !name.trim())) {
        assert.throws(make,{code:'invalid_params'}); assert.deepEqual(b.folders(),before)
      } else {
        const home = make(), p = b.homes.pathOf(home.folderWorkspaceId)
        assert.equal(dirname(p),root); assert.equal(p,join(root,home.folder))
        assert.match(home.folder,/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
        assert.equal(lstatSync(p).isDirectory(),true)
      }
    }
  }
  assert.deepEqual(readdirSync(f.dir),outsideBefore)
})
test('do not adopt, traverse or delete symlink collisions and replacement directories', t => {
  const f = fixture(t), b = f.open(), root = realpathSync(f.homesRoot), outside = join(f.dir,'outside')
  mkdirSync(outside); writeFileSync(join(outside,'sentinel'),'keep')
  symlinkSync(outside,join(root,'birch'),'dir')
  const a = b.create({name:'Birch'}); assert.equal(a.folder,'birch-2')
  const p = b.homes.pathOf(a.folderWorkspaceId)
  renameSync(p,p+'-original'); symlinkSync(outside,p,'dir')
  assert.equal(b.homes.pathOf(a.folderWorkspaceId),null)
  b.delete({botId:a.id,deleteFolder:true})
  assert.ok(lstatSync(p).isSymbolicLink()); assert.deepEqual(readdirSync(outside),['sentinel'])
  assert.equal(readFileSync(join(outside,'sentinel'),'utf8'),'keep')
  const g = b.homes.create({groupId:'1',name:'owned'}), path = b.homes.pathOf(g.folderWorkspaceId)
  renameSync(path,path+'-original'); mkdirSync(path)
  assert.equal(b.homes.pathOf(g.folderWorkspaceId),null)
  b.homes.remove(g.folderWorkspaceId); assert.ok(lstatSync(path).isDirectory())
})
test('missing homes stay listed, cannot be reallocated, and pathOf is null after restart', t => {
  const f = fixture(t); let b = f.open()
  const a = b.create({name:'Résumé'}), path = b.homes.pathOf(a.folderWorkspaceId)
  rmdirSync(path); f.close(); b = f.open()
  assert.equal(b.homes.pathOf(a.folderWorkspaceId),null)
  assert.equal(b.folders()[0].folderPath,path)
  const z = b.create({name:'Resume'}); assert.equal(z.folder,'resume-2')
  b.delete({botId:a.id}); assert.ok(b.homes.pathOf(z.folderWorkspaceId))
})
test('a deleted bot keeps its folder, empty or not; a deleted room gives up an empty one; files never change', t => {
  const f = fixture(t), b = f.open()
  for (const kind of ['bot','room']) for (const keep of [false,true]) {
    const name = kind + keep
    const a = kind === 'bot' ? b.create({name}) : b.homes.create({groupId:name,name})
    const path = b.homes.pathOf(a.folderWorkspaceId)
    if (keep) writeFileSync(join(path,'notes'),'original')
    if (kind === 'bot') b.delete({botId:a.id,deleteFolder:keep})
    else b.homes.remove(a.folderWorkspaceId)
    assert.equal(b.homes.pathOf(a.folderWorkspaceId),null)
    assert.equal(existsSync(path),keep || kind === 'bot')
    if (keep) assert.equal(readFileSync(join(path,'notes'),'utf8'),'original')
    assert.deepEqual(b.folders(),[]); assert.deepEqual(b.groups(),[])
  }
})
test('trusted parent alias works; root symlinks and a replaced root are not used', t => {
  const f = fixture(t), alias = join(f.dir,'alias'), host = join(f.dir,'host')
  mkdirSync(host); symlinkSync(host,alias,'dir'); f.deps.homesRoot = join(alias,'homes')
  const b = f.open(), a = b.create({name:'A'})
  assert.equal(b.homes.pathOf(a.folderWorkspaceId),join(realpathSync(host),'homes','a'))
  const root = join(host,'homes'), outside = join(f.dir,'outside')
  renameSync(root, root+'-saved'); mkdirSync(outside); symlinkSync(outside,root,'dir')
  assert.equal(b.homes.pathOf(a.folderWorkspaceId),null)
  assert.throws(() => b.create({name:'B'}))
  f.close(); assert.throws(() => f.open())
  assert.deepEqual(readdirSync(outside),[])
})
test('a failed database insert rolls back just the freshly reserved empty home', t => {
  const f = fixture(t,{ids:() => 'repeat'}), b = f.open()
  const a = b.create({name:'First'})
  const before = f.events.slice()
  assert.throws(() => b.create({name:'Second'}))
  assert.deepEqual(b.list(),[a]); assert.deepEqual(f.events,before)
  assert.deepEqual(readdirSync(f.homesRoot),['first'])
})
test('the place the person chose is used from the first folder on; folders made elsewhere stay where they are', t => {
  const said = [], f = fixture(t, { log: text => said.push(text) }), wanted = join(f.dir,'mine/bots')
  f.deps.wantedRoot = wanted
  let b = f.open(); const a = b.create({name:'A'}), at = join(realpathSync(f.dir),'mine/bots/a')
  assert.equal(b.homes.pathOf(a.folderWorkspaceId),at); assert.equal(existsSync(f.homesRoot),false)
  f.close(); b = f.open(); assert.deepEqual(said,[])
  // Another place, or none, later on: nothing moves and new ones go beside the old.
  for (const other of [join(f.dir,'other/bots'), null, 'not/absolute']) {
    f.close(); f.deps.wantedRoot = other; b = f.open()
    assert.equal(b.homes.pathOf(a.folderWorkspaceId),at); assert.match(said.pop(),/stay in .*mine\/bots/); assert.deepEqual(said,[])
  }
  const next = b.create({name:'B'}); assert.equal(b.homes.pathOf(next.folderWorkspaceId),join(at,'../b'))
  assert.equal(existsSync(join(f.dir,'other')),false)
})
test('a place that cannot be used does not keep the host from starting', t => {
  for (const wrong of ['relative', '/', 'file/bots']) {
    const said = [], f = fixture(t, { log: text => said.push(text) })
    writeFileSync(join(f.dir,'file'),'')
    f.deps.wantedRoot = wrong.includes('/bots') ? join(f.dir,wrong) : wrong
    const b = f.open(), a = b.create({name:'A'})
    assert.equal(b.homes.pathOf(a.folderWorkspaceId),join(realpathSync(f.homesRoot),'a')); assert.equal(said.length,1)
  }
})
