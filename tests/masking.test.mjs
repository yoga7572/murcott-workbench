import test from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { mkdtempSync,mkdirSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { init,append,show } from '../core/ledger.mjs'
import { search as searchLedger } from '../core/room.mjs'
import { pinRoot,initialize,rebuild,search as searchSources } from '../sources/index.mjs'

// All values are invented. Provider prefixes are split so scanners ignore this file.
const V='Zq7fakeValue0123'
const secrets={
  'full-width colon':['密码：'+V,V], 'traditional label':['密碼: '+V,V], 'key label':['金鑰：“'+V+'”',V],
  'token with full-width colon':['token：'+V,V], 'passwd':['passwd='+V,V], 'prefixed pwd':['export DB_PWD='+V,V],
  'aws variable':['AWS_SECRET_ACCESS_KEY='+V,V], 'connection URL':['postgres://svc:'+V+'@db.invalid/app',V],
  'URL without user':['redis://:'+V+'@cache.invalid',V], 'long flag':['mysql --password '+V+' app',V],
  'token flag':['cli --api-token "'+V+' two" run',V], 'gitlab':['push glpat'+'-'+V,V],
  'stripe':['charge sk'+'_live_'+V,V], 'cookie header':['Cookie: a=1; sid='+V,V],
  'set-cookie header':['set-cookie: sid='+V+'; Path=/',V],
  'escaped JSON':['{"body":"{\\"password\\": \\"'+V+' tail\\", \\"user\\":\\"kept-user\\"}"}',V],
  'twice escaped JSON':['x {\\\\\\"access_token\\\\\\":\\\\\\"'+V+'\\\\\\"}',V],
  'escaped cookie':['{\\"Cookie\\":\\"sid='+V+'; b=2\\"}',V],
  'value on the next line':['password:\n  '+V,V], 'bearer':['Authorization: Bearer '+V,V]
}
const plain=['密码：必须脱敏后再导出','--max-tokens 4096','see https://example.invalid:8080/a@b','--password --verbose',
  'the cookie jar is empty','git show abc:src/pwd.mjs']
function fixture(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'mask-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const repo=join(root,'repo'),ledger=join(root,'ledger'),file=join(root,'claude.jsonl')
  mkdirSync(repo);init(ledger,'p','owner')
  const own={project:'p',viewer:'owner'}
  const c={...own,owner:'owner',dir:join(root,'n4'),roots:[pinRoot(repo)],ledger,cas:join(root,'cas'),
    sources:[{kind:'claude',key:'cc',machine:'test',file}]}
  initialize(c,own)
  return {ledger,c,own,index:()=>readFileSync(join(root,'n4','index.sqlite')),
    sessions:texts=>{
      writeFileSync(file,texts.map(text=>JSON.stringify({cwd:repo,type:'user',uuid:'u',message:{role:'user',content:text}})).join('\n')+'\n')
      rebuild(c,own)
    }}
}

test('session index and host search mask the same credential shapes',t=>{
  const f=fixture(t),cases=Object.entries(secrets)
  f.sessions([...cases.map(([name,[text]],i)=>'case'+i+'. '+text),...plain])
  cases.forEach(([,[text]],i)=>append(f.ledger,'p','owner',{id:'s'+i,task:'T',kind:'say',scope:'main',text:'case'+i+'. '+text}))
  plain.forEach((text,i)=>append(f.ledger,'p','owner',{id:'p'+i,task:'T',kind:'say',scope:'main',text}))
  const view=show(f.ledger,'p','T','owner'),bytes=f.index()
  const leaks=[]
  cases.forEach(([name,[,value]],i)=>{
    const session=searchSources(f.c,f.own,'case'+i+'.').hits,event=searchLedger(view,'owner','case'+i+'.').messages
    assert.equal(session.length,1,name);assert.equal(event.length,1,name)
    if(session[0].snippet.includes(value)||!session[0].masked) leaks.push('session: '+name)
    if(event[0].text.includes(value)||!event[0].indexMasked) leaks.push('host: '+name)
  })
  assert.deepEqual(leaks,[])
  assert.equal(searchSources(f.c,f.own,V).total,0);assert.equal(searchLedger(view,'owner',V).total,0)
  assert.ok(!bytes.includes(V) && !bytes.includes(V.toLowerCase()))
  assert.equal(searchLedger(view,'owner','kept-user').total,1)
  for(const text of plain) {
    assert.equal(searchSources(f.c,f.own,text).total,1,text)
    assert.equal(searchLedger(view,'owner',text).total,1,text)
  }
})

test('a stored event ID that newer rules would refuse still replays',t=>{
  const f=fixture(t),id='glpat'+'-'+V
  const c={id,task:'T',kind:'say',scope:'main',text:'written before the rule'}
  const db=new DatabaseSync(join(f.ledger,'ledger.sqlite'))
  db.prepare('INSERT INTO events(id,actor,body) VALUES (?,?,?)').run(id,'owner',JSON.stringify(c));db.close()
  assert.equal(show(f.ledger,'p','T','owner').history[0].command.id,id)
  assert.equal(append(f.ledger,'p','owner',c).inserted,false)
  assert.throws(()=>append(f.ledger,'p','owner',{...c,id:id+'2'}),/non-secret pointer/)
})
