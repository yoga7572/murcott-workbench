import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync,mkdtempSync,rmSync,symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'

const source=fileURLToPath(new URL('../',import.meta.url))
test('command entry points run when reached through a symbolic link',t=>{
  const root=mkdtempSync('/tmp/me-');t.after(()=>rmSync(root,{recursive:true,force:true}))
  for(const dir of ['core','mods/workbench'])cpSync(join(source,dir),join(root,'real',dir),{recursive:true})
  symlinkSync(join(root,'real'),join(root,'dir'),'dir')
  symlinkSync(join(root,'real/core/murcott.mjs'),join(root,'murcott'))
  const env={PATH:process.env.PATH,HOME:root}
  const run=(...args)=>spawnSync(process.execPath,args,{cwd:root,env,encoding:'utf8'})
  const ledger=run(join(root,'dir/core/ledger.mjs'),'init',join(root,'l'),'p','owner')
  assert.deepEqual([ledger.status,ledger.stdout],[0,'{"protocol":5,"initialized":true,"project":"p"}\n'],ledger.stderr)
  const room=run(join(root,'dir/core/room.mjs'),'demo',join(root,'r'))
  assert.deepEqual([room.status,room.stdout],[0,'{"protocol":5,"initialized":true,"project":"demo"}\n'],room.stderr)
  for(const path of ['murcott','dir/core/murcott.mjs']) {
    const cli=run(join(root,path),'packet')
    assert.equal(cli.status,1,path);assert.match(cli.stderr,/credential required/)
  }
  // Importing must stay silent, including when argv names a file that does not exist.
  const quiet=run('--input-type=module','-e',['ledger','room','murcott']
    .map(x=>'await import('+JSON.stringify(join(root,'dir/core/'+x+'.mjs'))+')').join(';'),'missing-file')
  assert.deepEqual([quiet.status,quiet.stdout,quiet.stderr],[0,'',''])
})
