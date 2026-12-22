import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,readFileSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createUsageAdapter} from '../core/usage/index.mjs';

// This represents the host boundary, not an N3 server or a real session lookup.
test('offline route reads only the explicitly staged archive, using host-bound identity',()=>{
  const tmp = mkdtempSync(join(tmpdir(),'murcott-n6-'));
  try {
    const file = join(tmp,'clip.jsonl');
    writeFileSync(file,readFileSync(new URL('./n6-fixtures/claude.jsonl',import.meta.url)));
    const bundles = new Map([['P',{project:'P',owner:'u',dispatches:[{
      project:'P',task:'T',seat:'S',dispatch:'D',cli:'claude',cwd:'/work/T',startMs:0,endMs:100
    }],sources:[{project:'P',cli:'claude',session:'c-1',cwd:'/work/T',
      jsonl:readFileSync(file,'utf8'),marks:[{line:1,atMs:25}]}]}]]);
    const usage = createUsageAdapter(project=>bundles.get(project));
    const route = (trusted,request)=>usage({identity:trusted,path:request.path,
      query:request.query,body:request.body});
    const get = {path:'/usage',query:{},body:null,identity:{project:'P',actor:'u',role:'owner'}};
    assert.throws(()=>route(undefined,get),{code:'FORBIDDEN'});
    assert.throws(()=>route({project:'P',actor:'other',role:'seat'},get),{code:'FORBIDDEN'});
    const r = route({project:'P',actor:'u',role:'owner'},get);
    assert.equal(r.tasks[0].seats[0].runs[0].fields.output.value,2005);
    assert.deepEqual(r.rows.map(x=>[x.dispatch,x.line]),[['D',1]]);
  } finally { rmSync(tmp,{recursive:true,force:true}); }
});
