import { STUCK,STUCK_ENV } from './patience.mjs'
import {test} from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync,mkdirSync,rmSync,realpathSync } from 'node:fs'
import { promisify } from 'node:util'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'

test('nested Node N8 suites, including real N3 Unix HTTP, under long TMPDIR with spaces',{timeout:STUCK},async t=>{
  const root=realpathSync(mkdtempSync(join(tmpdir(),'n8 nested suites ')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const long=join(root,...Array.from({length:3},(_,i)=>'long temp directory '+i+' '+('x'.repeat(25))))
  mkdirSync(long,{recursive:true,mode:0o700})
  assert.ok(Buffer.byteLength(long)>110&&long.includes(' '))
  const entries=['n8-host.test.mjs','n8-service.test.mjs','n8-manual.test.mjs']
    .map(name=>fileURLToPath(new URL('./'+name,import.meta.url)))
  const {stdout}=await promisify(execFile)(process.execPath,
    ['--test','--test-reporter=tap','--test-concurrency=1',...entries],{
      cwd:root,env:{HOME:root,TMPDIR:long,TEMP:long,TMP:long,...STUCK_ENV,MURCOTT_N8_TEST_PRIVATE:'N8_PARENT_ONLY_SENTINEL'},
      encoding:'utf8',timeout:STUCK,maxBuffer:2<<20
    })
  // A filtering mistake or empty nested suite isn't a pass.
  for(const expected of ['AC-23:', 'AC-28:', 'AC-29:', 'ordinary executable hook'])
    assert.ok(stdout.includes(expected),expected+' must actually run')
  assert.match(stdout,/^# fail 0\s*$/m)
})
