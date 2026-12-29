import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { openTabBook } from '../core/pane/tabs.mjs'
import { registerPaneRpc } from '../core/pane/rpc.mjs'
import { projectCodexCapability, projectCodexLauncher } from '../core/pane/project-codex.mjs'
import { openRepoStore } from '../core/repo/store.mjs'
import { assemble } from '../core/rpc/assemble.mjs'
import { backend } from './pane-fixtures/backend.mjs'
import { until, STUCK } from './patience.mjs'

const program='session.tabs.createTerminal'
function fixture(t,base=tmpdir()) {
  const root=realpathSync(mkdtempSync(join(base,'mct-')))
  t.after(()=>rmSync(root,{recursive:true,force:true}))
  const cwd=join(root,"Notes '$HOME' [1]"), home=join(root,'home')
  for (const path of [home,cwd,...['tmp','config','run','state','host','bin'].map(dir=>join(root,dir))])
    mkdirSync(path,{mode:0o700})
  const id='repo::'+cwd, places=()=>[{id,root:cwd}]
  const env={HOME:home,ZDOTDIR:home,CFFIXED_USER_HOME:home,SHELL:join(root,'bin/zsh'),
    PATH:join(root,'bin')+':/bin:/usr/bin',LANG:'en_US.UTF-8',TMPDIR:join(root,'tmp'),
    HC_SESSION:'ct',XDG_RUNTIME_DIR:join(root,'run'),XDG_STATE_HOME:join(root,'state'),XDG_CONFIG_HOME:join(root,'config')}
  // A shell with no global profiles, no other executables on its PATH and no real agent.
  writeFileSync(env.SHELL,'#!/bin/sh\nexport PATH="$HOME" ZDOTDIR="$HOME"\nexec /bin/zsh -d "$@"\n',{mode:0o700})
  writeFileSync(join(home,'codex'),'#!/bin/sh\nprintf "wrong path" > "$HOME/fallback"\nexit 1\n',{mode:0o700})
  const request={worktree:'id:'+id,projectTerminal:'codex',select:true,activate:false,navigation:'caller'}
  return {root,env,cwd,home,id,places,request}
}

function register(tabs,terminals,projectTerminal) {
  const methods=new Map()
  registerPaneRpc({method:(name,fn)=>methods.set(name,fn),stream(){}},{tabs,terminals,projectTerminal})
  return p=>methods.get(program)(p)
}

test('direct Codex has no prompt, caller arguments, pasted input, seat or borrowed terminal',async t=>{
  const f=fixture(t), terminals=backend(), made=[]
  const create=terminals.create
  terminals.create=spec=>{ made.push(spec);return create(spec) }
  const tabs=await openTabBook({path:':memory:',terminals})
  t.after(()=>tabs.close())
  const open=register(tabs,terminals,projectCodexLauncher({...f,tabs}))
  const existing=await open({worktree:f.id})
  const a=await open(f.request), b=await open(f.request)
  assert.equal(new Set([existing,a,b].map(r=>r.tab.terminal)).size,3)
  assert.equal(made.length,3)
  const {argv,env,cwd}=made[1]
  assert.equal(env,undefined)
  assert.equal(cwd,f.cwd)
  assert.equal(argv[0],f.env.SHELL)
  assert.equal(argv[1],'-ilc')
  assert.equal(argv[2].includes(f.cwd),false)
  assert.doesNotMatch(argv[2],/CODEX_HOME|--resume|--trust|--prompt|hooks|app-server|eval/)
  assert.deepEqual(argv.slice(3),['codex',f.cwd])
  assert.equal(terminals.attached.length,0)
  assert.equal((await tabs.inventory()).every(r=>r.agent===null),true)
})

test('plain terminal routes and unregistered workspaces cannot smuggle launch options into the direct action',async t=>{
  const f=fixture(t)
  const tabs={createTerminal(){assert.fail('must not start')}}
  const open=register(tabs,{},projectCodexLauncher({...f,tabs}))
  for (const extra of [{command:'other'},{agent:'codex'},{agentPrompt:'text'},{prompt:'text'},{cwd:f.cwd},
      {argv:['other']},{shell:'/bin/sh'},{env:{}},{run:{}},{existing:'t7'},{projectTerminal:'claude'},{select:false}]) {
    await assert.rejects(open({...f.request,...extra}),{code:'unsupported_terminal_launch'})
  }
  for (const worktree of ['folder:room','id:repo::'+f.home,'id:other::'+f.cwd])
    await assert.rejects(open({...f.request,worktree}),{code:'invalid_worktree'})
  assert.throws(()=>register(tabs,{},null)(f.request),{code:'unsupported_terminal_launch'})
  assert.equal(projectCodexLauncher({...f,env:{SHELL:'/bin/fish'},tabs}),null)
  const missing=projectCodexLauncher({...f,tabs,places:()=>[{id:f.id,root:join(f.home,'absent')}]})
  await assert.rejects(missing(f.request),{code:'invalid_worktree'})
})

test('login zsh uses a function or alias with no arguments after the profile changes folder', {skip:!existsSync('/bin/zsh')},async t=>{
  const f=fixture(t)
  const open=projectCodexLauncher({...f,tabs:{createTerminal(_p,{run}){return run.argv}}})
  const [shell,...args]=await open(f.request)
  for (const definition of ['codex() { fixture "$@"; }',"alias codex=fixture"]) {
    writeFileSync(join(f.home,'.zshrc'),'cd "$HOME"\nfixture() { printf "%s\\n%s\\n" "$PWD" "$#"; }\n'+definition+'\n')
    const child=spawnSync(shell,args,{cwd:f.cwd,env:f.env,input:'',encoding:'utf8',timeout:4000})
    assert.equal(child.status,0,child.stderr)
    assert.equal(child.stdout,f.cwd+'\n0\n')
    assert.equal(existsSync(join(f.home,'fallback')),false)
  }
  writeFileSync(join(f.home,'.zshrc'),'PATH=/no-programs\n')
  const absent=spawnSync(shell,args,{cwd:f.cwd,env:f.env,input:'',encoding:'utf8',timeout:4000})
  assert.equal(absent.status,1)
  assert.match(absent.stdout,/codex was not found/)
})

const core=process.env.MURCOTT_HERDR_CORE, bridge=process.env.MURCOTT_TERM_BIN
test('real Herdr PTY runs only a synthetic shell function and receives no automatic answer',
  {skip:!core || !bridge || !existsSync('/bin/zsh'),timeout:STUCK},async t=>{
  const f=fixture(t,'/tmp')
  const output=join(f.home,'called')
  writeFileSync(join(f.home,'.zshrc'),[
    'cd "$HOME"',
    'codex() {',
    '  [[ -t 0 && -t 1 ]] || return 8',
    // Publish the entire observation at once. A redirected file can be empty
    // between its creation and the shell builtin's first write.
    '  printf "%s\\n%s\\n" "$PWD" "$#" > "$HOME/calling" && /bin/mv "$HOME/calling" "$HOME/called"',
    '  printf "Fixture is awaiting input.\\n"',
    '  if IFS= read -r reply; then printf "unexpected" > "$HOME/input"; fi',
    '}'
  ].join('\n'))
  const dir=join(f.root,'host'), db=openRepoStore(join(dir,'repo.sqlite'))
  db.addRepo({id:'repo',path:f.cwd,displayName:'Notes',badgeColor:'blue',addedAt:1,settings:{kind:'folder'}})
  db.close()
  const server=action=>execFileSync(core,['server',action],{env:f.env,cwd:f.root,timeout:12000,stdio:'ignore'})
  server('start')
  let app
  try {
    const methods=new Map()
    const env={...f.env,MURCOTT_CORE_SOCKET:join(f.root,'run/herdr-core/ct.sock'),MURCOTT_TERM:bridge}
    app=await assemble({method:(name,fn)=>methods.set(name,fn),stream(){},standIn(){},empty(){}},{env,stateDir:dir})
    assert.ok(app.capabilities.includes(projectCodexCapability))
    const {tab}=await methods.get(program)(f.request)
    assert.ok(tab.terminal)
    await until(()=>existsSync(output),'the synthetic function in the new PTY')
    assert.equal(readFileSync(output,'utf8'),f.cwd+'\n0\n')
    assert.equal(existsSync(join(f.home,'fallback')),false)
    const live=(await app.terminals.list()).filter(t=>t.alive)
    assert.equal(live.length,1)
    assert.equal(live[0].labels.worktree,f.id)
    assert.equal(existsSync(join(f.home,'input')),false)
    await app.terminals.kill(live[0].handle)
    await until(async()=>!(await app.terminals.list()).some(t=>t.alive),'fixture terminal exit')
  } finally {
    try { await app?.close() } finally { server('stop') }
  }
})
