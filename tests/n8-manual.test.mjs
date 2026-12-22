import {test} from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync,mkdirSync,rmSync,realpathSync,writeFileSync,readFileSync,symlinkSync,existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { manual,manualChannel,replacements } from '../core/plugins/manual.mjs'
import { plugins } from '../core/plugins/host.mjs'
import { digest } from '../core/plugins/protocol.mjs'

const identity={actor:'owner',role:'owner',project:'p'}
function setup(t,mode='verified') {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'n8-x-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const git=realpathSync(['/usr/bin/git','/bin/git'].find(existsSync))
  const tree=join(root,'trees','a');mkdirSync(tree,{recursive:true,mode:0o700})
  const child=(args)=>execFileSync(git,args,{cwd:tree,encoding:'utf8',env:{HOME:root,
    GIT_CONFIG_GLOBAL:'/dev/null',GIT_CONFIG_NOSYSTEM:'1',GIT_AUTHOR_NAME:'Fixture',GIT_COMMITTER_NAME:'Fixture',
    GIT_AUTHOR_EMAIL:'test@invalid',GIT_COMMITTER_EMAIL:'test@invalid'}}).trim()
  child(['init','-q']);writeFileSync(join(tree,'sample.txt'),'before\n')
  child(['add','sample.txt']);child(['-c','core.hooksPath=/dev/null','commit','-qm','fixture'])
  const base=child(['rev-parse','HEAD'])
  const b={project:'p',task:'T',assignment:'a',seat:'external',requestedModel:'test-model',base,
    checks:['contents'],sources:{'sample.txt':'before\n'},tests:{'expected.txt':'after\n'},spec:'Replace the sample.',
    counterexamples:'Changed only trailing whitespace does not pass.'}
  const done=[],args={identity,project:'p',privateRoot:root,git,
    lookup:x=>x.assignment==='a'?b:null,candidate:x=>done.push(['candidate',x]),
    receipt:x=>done.push(['receipt',x])}
  if(mode!=='offline')args.check=x=>{
    done.push(['check',x.check])
    const passed=readFileSync(join(x.tree,'sample.txt'),'utf8')==='after\n'
    return {candidate:mode==='wrong'?'unrelated':x.candidate,check:x.check,
      outcome:passed?'passed':'failed',evidence:'local-file-compare'}
  }
  const m=manual(args),dir=fileURLToPath(new URL('../plugins',import.meta.url)),
    host=plugins({exception:()=>{},project:'p',identity,roots:{builtin:dir}})
  host.install('builtin','manual')
  const channel=manualChannel(host,m)
  const patch={version:1,project:'p',assignment:'a',base,edits:[{path:'sample.txt',before:digest('before\n'),after:'after\n'}]}
  const attachment=join(root,'inbox','a.patch');writeFileSync(attachment,JSON.stringify(patch))
  return {root,tree,base,b,child,channel,patch,attachment,done,m,args,git}
}
test('AC-28: self-contained folder; external candidate commit, local check THEN receipt',async t=>{
  const f=setup(t),pack=await f.channel.export(identity,'a')
  for(const name of ['spec.md','counterexamples.md','src/sample.txt','tests/expected.txt','RETURN.md','manifest.json']){
    const text=readFileSync(join(pack.directory,name),'utf8')
    assert.ok(text.length);assert.ok(!text.includes(f.root))
  }
  const r=await f.channel.import(identity,'a',f.attachment)
  assert.deepEqual(f.done.map(x=>x[0]),['candidate','check','receipt'])
  assert.deepEqual([r.record.origin,r.record.requestedModel,r.record.actualModel,r.record.candidate],
    ['external-seat','test-model','unknown',f.child(['rev-parse','HEAD'])])
  assert.equal(f.child(['rev-parse','HEAD^']),f.base);assert.match(f.child(['log','-1','--format=%s']),/a; requested test-model/)
  assert.equal(r.receipt.work,'DONE');await assert.rejects(f.channel.import(identity,'a',f.attachment))
})
test('no local runner or wrong candidate evidence means NO receipt',async t=>{
  for(const mode of ['offline','wrong']){
    const f=setup(t,mode);await f.channel.export(identity,'a')
    const r=await f.channel.import(identity,'a',f.attachment)
    assert.equal(r.receipt,null);assert.ok(!f.done.some(x=>x[0]==='receipt'))
  }
})
test('cross-project/package and path confusion, tampered base, unexported input denied before commit',async t=>{
  const f=setup(t)
  await assert.rejects(f.m.import(identity,'a',f.attachment))
  assert.throws(()=>f.m.export({...identity,project:'other'},'a'))
  assert.throws(()=>manual({...f.args,identity:{...identity,project:'q'},project:'q'}),/WRONG_PROJECT/)
  f.m.export(identity,'a')
  await assert.rejects(f.m.import(identity,'a',join(f.root,'other.patch')),/INBOX/)
  for(const p of [{...f.patch,assignment:'other'},{...f.patch,project:'q'},{...f.patch,base:'0'.repeat(40)},
    ...['../outside','.git/config','/tmp/x','a\\b','missing.txt'].map(path=>({...f.patch,edits:[{...f.patch.edits[0],path}]})),
    {...f.patch,edits:[{...f.patch.edits[0],before:'0'.repeat(64)}]},
    {...f.patch,edits:[...f.patch.edits,...f.patch.edits]}]){
    assert.throws(()=>replacements(p,f.b))
  }
  f.b.requestedModel='changed';await assert.rejects(f.m.import(identity,'a',f.attachment),/CHANGED/)
  f.b.requestedModel='test-model';rmSync(join(f.tree,'sample.txt'));symlinkSync(f.attachment,join(f.tree,'sample.txt'))
  await assert.rejects(f.m.import(identity,'a',f.attachment));assert.equal(f.done.length,0)
  assert.equal(f.child(['rev-parse','HEAD']),f.base)
})
