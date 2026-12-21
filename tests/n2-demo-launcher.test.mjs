import test from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const source = fileURLToPath(new URL('../',import.meta.url))

function stage(t) {
  const home = mkdtempSync(join(tmpdir(),'n2-launcher-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  const launcher = readFileSync(join(source,'tools','demo.py'),'utf8')
  // Consume the real launcher's staging list: do not keep a second list or
  // permit Node to resolve core files/catalogs from the repository as a fallback.
  const stageBlock = launcher.match(/^    shutil\.copytree\(SOURCE \/ "mods" \/ "workbench", mod\)\r?\n    for name in (\("[a-z0-9.-]+"(?:, "[a-z0-9.-]+")*\)):\r?\n        shutil\.copyfile\(SOURCE \/ "core" \/ name, mod \/ name\)$/m)
  assert.ok(stageBlock,'desktop staging contract changed; update the Node fixture with the launcher')
  const launch = launcher.match(/^\s*tab = command\("tab\.new", mod="workbench",[^\r\n]*\bprops=(\{[^\r\n]*\})\)\s*$/m)
  assert.ok(launch,'desktop launcher must provide explicit panel properties')
  const bound = JSON.parse(launch[1])
  const mod = join(home,'mods','workbench')
  const data = join(home,'workbench-data')
  mkdirSync(join(home,'mods'))
  cpSync(join(source,'mods','workbench'),mod,{recursive:true})
  for(const [,name] of stageBlock[1].matchAll(/"([^"]+)"/g))
    cpSync(join(source,'core',name),join(mod,name))
  const run = (script,args,input) => spawnSync(process.execPath,[script,...args],{cwd:home,encoding:'utf8',input})
  const cli = (script,...args) => {
    const r=run(join(mod,script),args)
    assert.equal(r.status,0,r.stderr)
    return JSON.parse(r.stdout)
  }
  assert.deepEqual(cli('room.mjs','demo',data),{protocol:5,initialized:true,project:bound.project})
  return {home,mod,data,bound,run,cli}
}

test('desktop staging list boots the isolated demo and binds viewer on its real CLI',t=>{
  const {data,bound,cli,mod,run}=stage(t)
  const view=cli('room.mjs','view',data,bound.project,bound.task,'',bound.viewer)
  assert.equal(view.brief.viewer,'reviewer')
  assert.equal(view.brief.currentRule.unsigned,true)
  assert.equal(view.brief.review.unsigned,true)
  assert.equal(view.messages.find(m=>m.id==='job1').unsigned,null)
  const noViewer=run(join(mod,'room.mjs'),['view',data,bound.project,bound.task,''])
  assert.notEqual(noViewer.status,0)
  assert.equal(noViewer.stdout,'')
})

async function renderStage(staged,bound,edit) {
  const {home,mod,run}=staged
  const {panelStrings}=await import(pathToFileURL(join(mod,'locale.mjs')).href)
  const product=await import(pathToFileURL(join(mod,'product.mjs')).href)
  const panelSource=readFileSync(join(mod,'main.js'),'utf8')
    .replace(/^import .*$/gm,'').replace('export default class','return class')
  const strings=[]
  const view=()=>new Proxy({}, {get:(_,key)=>(...args)=>{
    if(key==='child') {
      assert.notEqual(args[0],null,'the panel passed null as a rendered text child')
      if(typeof args[0]==='string') strings.push(args[0])
    }
    if(key==='when' && args[0])args[1](view())
    return view()
  }})
  const InputState={new:()=>({on(){},value:()=>''})}
  const exec=async(cmd,argv)=>{
    assert.equal(cmd,'node')
    assert.equal(argv[0],join(mod,'room.mjs'))
    const result=run(argv[0],argv.slice(1))
    assert.equal(result.status,0,result.stderr)
    return {code:result.status,stdout:edit ? JSON.stringify(edit(JSON.parse(result.stdout))) : result.stdout}
  }
  const Panel=Function('View','appHome','exec','props','checking','InputState','panelStrings',
    'WORKBENCH_MODULE','WORKBENCH_DATA_DIR','theme','div','h_flex','v_flex','Input',panelSource)(
    class{},()=>home,exec,()=>bound,()=>false,InputState,panelStrings,
    product.WORKBENCH_MODULE,product.WORKBENCH_DATA_DIR,()=>({}),view,view,view,{new:view})
  const panel=new Panel(), cx={notify(){},spawn(fn){this.pending=fn(this)}}
  panel.init(null,cx)
  await cx.pending
  assert.equal(panel.status,'ready')
  panel.render()
  assert.ok(!strings.some(s=>s==='null'||s.startsWith('null · ')))
  return {strings,ui:panelStrings(bound.locale),data:panel.data}
}

test('actual panel shows unsigned only when true in messages and summaries in all three locales',async t=>{
  const staged=stage(t), {bound,data,mod,run}=staged
  const pending=[
    {id:'automation',kind:'mandate',ref:'q1',trigger:'candidate',expiresAt:1893456000000,actions:['run-check'],lines:['build'],seats:['developer'],
      maxSeconds:30,maxRounds:1,maxUnits:50,stop:'stop on first failure'},
    {id:'reuse',kind:'dispatch',line:'build',role:'dev',job:'dev-2',seat:'developer',rev:1,gen:2,reuse:'csv-v1'}
  ]
  for(const locale of ['zh-CN','zh-TW','en']) {
    const {strings,ui}=await renderStage(staged,{...bound,locale})
    const mark=label=>label+' · '+ui.unsigned
    assert.ok(strings.includes(mark(ui.kind.rule)))
    assert.ok(strings.includes(mark(ui.kind.judge)))
    assert.ok(strings.includes(mark(ui.ruleVersion(1))))
    assert.ok(strings.includes(mark(ui.acceptance(ui.verdict.FAIL))))
    assert.ok(strings.includes(ui.kind.dispatch))
    assert.ok(!strings.includes(mark(ui.kind.dispatch)))
    const signed=await renderStage(staged,{...bound,locale},view=>{
      // Exercise the signed rendering branch with the same response shape.
      // The storage suite separately verifies actual signed events.
      view.brief.currentRule.unsigned=false
      view.messages.find(m=>m.id==='r1').unsigned=false
      return view
    })
    assert.ok(signed.strings.includes(ui.ruleVersion(1)))
    assert.ok(!signed.strings.includes(mark(ui.ruleVersion(1))))
    assert.ok(!signed.strings.includes(mark(ui.kind.rule)))
  }
  for(const c of pending) {
    const r=run(join(mod,'ledger.mjs'),['append',data,bound.project,'product'],
      JSON.stringify({task:bound.task,...c}))
    assert.equal(r.status,0,r.stderr)
  }
  const {strings,ui,data:reply}=await renderStage(staged,{...bound,viewer:'product',locale:'en'})
  const mandate=reply.brief.n2.mandates.find(m=>m.id==='automation')
  assert.equal(mandate.trigger,'candidate')
  assert.equal(mandate.expiresAt,1893456000000)
  assert.equal(reply.messages.find(m=>m.id==='automation').text,null)
  assert.ok(strings.includes(ui.kind.mandate+' · '+ui.unsigned))
  assert.ok(strings.includes('build · dev-2 · '+ui.ruleVersion(1)+' · '+ui.unsigned))
  assert.ok(strings.includes('check · review-1 · '+ui.ruleVersion(1)))
})
