import test from 'node:test'
import assert from 'node:assert/strict'
import {readdirSync,readFileSync, mkdirSync, mkdtempSync, rmSync, truncateSync, statSync, existsSync} from 'node:fs'
import {spawnSync} from 'node:child_process'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {append as put, show as see, event} from '../core/ledger.mjs'
import {brief, demo, room, search, DEMO_PROJECT as P} from '../core/room.mjs'
import {PRODUCT_NAME, README_CHILD_ENV} from '../mods/workbench/product.mjs'

const append = (dir, who, c) => put(dir, P, who, c)
const show = (dir, task) => see(dir, P, task,'product')
const cli = fileURLToPath(new URL('../core/room.mjs', import.meta.url))

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(),'workbench-'))
  t.after(() => {
    rmSync(root, {recursive:true,force:true})
    assert.equal(existsSync(root),false)
  })
  const dir = join(root,'room')
  demo(dir)
  const read = () => show(dir,'export')
  const event = id => read().history.find(e => e.command.id===id).command
  return {dir,read,event}
}

test('a shortened final page rejects both read and append', t=>{
  const {dir,read}=fixture(t)
  const file=join(dir,'ledger.sqlite')
  truncateSync(file,statSync(file).size-1)
  assert.throws(read)
  assert.throws(()=>room('note',dir,P,'export','x','panel'))
})

test('same job cannot erase rejection by delivering a different candidate', t=>{
  const {dir,read,event}=fixture(t)
  const prior=read()
  assert.throws(()=>append(dir,'developer',{...event('c1'),id:'late',cand:'other'}),/dispatch/)
  assert.deepEqual(read(),prior)
  const stale={...event('j1'),id:'j2',verdict:'PASS',ref:'done1',text:'first review only'}
  assert.throws(()=>append(dir,'product',stale),/stale review/)
  assert.equal(read().verdict,'FAIL')
  append(dir,'product',{...stale,ref:'j1',text:'explicit correction'})
  assert.equal(read().verdict,'PASS')
  assert.equal(brief(read(),'product').previousFailure.id,'j1')
})

test('a new dispatch keeps the last rejection visible without carrying its verdict', t=>{
  const {dir,read,event}=fixture(t)
  append(dir,'product',{...event('job1'),id:'job2',gen:2,job:'dev-2'})
  const current=brief(read(),'product')
  assert.equal(current.previousFailure.id,'j1')
  assert.equal(current.verdict,'UNDECIDED')
  assert.equal(current.report,null)
  // The review line on csv-v1 is not replaced by re-dispatching the build
  // line, so its counterexample and the question it prompted stay current.
  assert.deepEqual(current.counterexamples,[])
  assert.equal(current.byOtherCandidate[0].candidate,'csv-v1')
  assert.deepEqual(current.byOtherCandidate[0].reviewerCounterexamples.map(x=>x.id),['ex1'])
  assert.deepEqual(current.questions.map(x=>x.id),['ask1'])
  assert.equal(current.proposal,null)
  assert.equal(current.lines.find(l=>l.line==='check').candidate,'csv-v1')
})

test('a dropped append response can be reconciled by reopening the receipt, without sending again', t=>{
  const {dir,read,event}=fixture(t)
  const cmd={...event('q1'),scope:'aside',id:'stable-1',text:'收到吗？'}
  const result=spawnSync(process.execPath,[fileURLToPath(new URL('../core/ledger.mjs',import.meta.url)),'append',dir,P,'reviewer'],
    {input:JSON.stringify(cmd),stdio:['pipe','ignore','pipe']})
  assert.equal(result.stdout,null)
  const hits=read().history.filter(x=>x.command.id===cmd.id)
  assert.deepEqual(hits.map(({actor,command,obsolete})=>({actor,command,obsolete})),[{actor:'reviewer',command:cmd,obsolete:false}])
  assert.equal(read().verdict,'FAIL')
})

test('separate context for a new reader survives 50 questions and a long tool log', t=>{
  const {dir,read}=fixture(t)
  const initial=brief(read(),'product')
  for(let i=0;i<50;i++) room('note',dir,P,'export','旁问 '+i+' 需要支持其他格式吗？','panel')
  append(dir,'developer',{task:'export',kind:'reply',ref:'c1',id:'log',text:'output line\n'.repeat(5000)})
  const current=read()
  assert.deepEqual(brief(current,'product'),initial)
  assert.equal(search(current,'product','旁问 49').total,1)
  assert.equal(search(current,'product','短号码').messages.some(x=>x.id==='r1'),true)
  assert.equal(search(current,'product','ex1').messages.some(x=>x.id==='ex1'),true)
  assert.equal(search(current,'product').messages.length,25)
  assert.equal(initial.original.id,'q1')
  assert.equal(initial.counterexamples[0].id,'ex1')
  assert.equal(initial.questions[0].id,'ask1')
})

test('I 按编号直达原件不受 50 条后续提及影响，搜索回报总数并说明截断', t=>{
  const {dir}=fixture(t)
  const text='node --test --test-name-pattern="same job" tests/integration.test.mjs'
  append(dir,'developer',{task:'export',kind:'reply',ref:'done1',id:'orig-run',text})
  for(let i=0;i<50;i++) room('note',dir,P,'export','旁问 '+i+'：orig-run 还要再跑吗？','panel')
  const hit=event(dir,P,'export','orig-run','product')
  assert.deepEqual([hit.id,hit.actor,hit.kind,hit.text,hit.obsolete],['orig-run','developer','reply',text,false])
  assert.equal(hit.seq,11)
  assert.deepEqual(room('get',dir,P,'export','orig-run','product'),hit)
  const r=spawnSync(process.execPath,[cli,'get',dir,P,'export','orig-run','product'],{encoding:'utf8'})
  assert.equal(r.status,0,r.stderr); assert.deepEqual(JSON.parse(r.stdout),hit)
  const found=search(show(dir,'export'),'product','orig-run')
  assert.deepEqual([found.total,found.shown,found.truncated,found.limit],[51,25,true,25])
  assert.equal(found.messages.some(x=>x.id==='orig-run'),false) // ranking alone loses it
  assert.throws(()=>event(dir,P,'export','no-such-id','product'),/no event/)
  assert.throws(()=>event(dir,P,'other-task','orig-run','product'),/no event/)
})

// Execute the fenced shell block verbatim. The shell function is a harness:
// it pins the current Node binary and, on the failure path, proves that the
// SQLite file exists immediately before failing. No stdout scraping for paths.
const readmeHarness=String.raw`
readme_node=$1
mode=$2
node() {
  if [ "$#" -ge 3 ] && [ "$1" = core/room.mjs ] && [ "$2" = demo ]; then
    case "$3" in "$TMPDIR"/*/data) ;; *) return 96 ;; esac
  fi
  if [ "$mode" = fail ] && [ "$#" -ge 3 ] && [ "$1" = core/room.mjs ] && [ "$2" = get ]; then
    test -s "$3/ledger.sqlite" || return 97
    printf '%s\n' 'injected failure after ledger creation' >&2
    return 98
  fi
  command "$readme_node" "$@" || return "$?"
  if [ "$#" -eq 1 ] && [ "$1" = --test ]; then
    printf '%s\n' 'README child suite completed'
  fi
}
`

test('M README 示例：原样执行子套件和示例，成功与失败均清理',
  {skip: process.env[README_CHILD_ENV]==='1' ? 'outer M is running the exact shell block' : false}, t=>{
  const root=mkdtempSync(join(tmpdir(),'workbench-readme-'))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const temp=join(root,'examples with spaces')
  mkdirSync(temp)
  const cwd=fileURLToPath(new URL('../',import.meta.url))
  const readme=readFileSync(join(cwd,'README.md'),'utf8')
  assert.equal(readme.split('\n')[0],'# '+PRODUCT_NAME)
  const blocks=[...readme.matchAll(/^\x60\x60\x60sh\n([\s\S]*?)^\x60\x60\x60$/gm)]
  assert.equal(blocks.length,1)
  const script=blocks[0][1]
  const env={...process.env,TMPDIR:temp,[README_CHILD_ENV]:'1'}
  delete env.NODE_TEST_CONTEXT
  const run=mode=>spawnSync('sh',['-eu','-c',readmeHarness+script,'readme-test',process.execPath,mode],
    {cwd,env,encoding:'utf8',maxBuffer:8*1024*1024})

  const r=run('pass')
  assert.equal(r.status,0,r.stderr+'\n'+r.stdout)
  assert.match(r.stdout,/README child suite completed/)
  assert.deepEqual(readdirSync(temp),[])
  const [created,b,v,h,n,g]=r.stdout.trimEnd().split('\n').slice(-6).map(s=>JSON.parse(s))
  assert.equal(created.project,'demo');assert.equal(created.initialized,true)
  assert.deepEqual([b.viewer,b.verdict,b.work,b.candidate,b.counterexamples[0].id],
    ['product','FAIL','DONE','csv-v1','ex1'])
  assert.equal(v.viewer,'reviewer')
  assert.ok(h.messages.some(x=>x.id==='ex1'))
  assert.equal(n.messages[0].text,'Which cases still fail?')
  assert.equal(g.actor,'reviewer')

  const failed=run('fail')
  assert.equal(failed.status,98,failed.stderr+'\n'+failed.stdout)
  assert.match(failed.stdout,/README child suite completed/)
  assert.match(failed.stderr,/injected failure after ledger creation/)
  assert.deepEqual(readdirSync(temp),[])

  const example=join(root,'wrong-project')
  demo(example)
  const bad=spawnSync(process.execPath,[cli,'brief',example,'elsewhere','export','product'],{encoding:'utf8'})
  assert.notEqual(bad.status,0);assert.match(bad.stderr,/project mismatch/)
})
