import { execFileSync } from 'node:child_process'
import { mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { prepareWriter } from '../core/dispatch/workspace.mjs'
import { ENV_PREFIX as E } from '../mods/workbench/product.mjs'

export function temp(t) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'murcott-n7-')))
  t.after(()=>rmSync(root,{force:true,recursive:true}))
  return root
}
export function savedRepo(root) {
  const repo=join(root,'repo'),parent=join(root,'trees'),meta=join(root,'meta')
  for(const d of [repo,parent,meta])mkdirSync(d,{mode:0o700})
  const git=(...a)=>execFileSync('git',['-c','core.hooksPath=/dev/null','-C',repo,...a],{
    env:{PATH:'/usr/bin:/bin',HOME:root,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
      GIT_AUTHOR_NAME:'Fixture',GIT_COMMITTER_NAME:'Fixture',GIT_AUTHOR_EMAIL:'x@example.invalid',
      GIT_COMMITTER_EMAIL:'x@example.invalid'},stdio:['ignore','pipe','pipe'],encoding:'utf8'}).trim()
  git('init','-q')
  writeFileSync(join(repo,'source.txt'),'fixture\n');git('add','--','source.txt');git('commit','-qm','fixture')
  const base=git('rev-parse','HEAD'),tree=prepareWriter({repo,parent,leaf:'work',base,branch:'n7/test',meta})
  return {repo,parent,meta,base,tree}
}
export function route(root,tree=null) {
  return {project:'p',task:'T',ref:'d',job:'j',line:'build',gen:1,rev:1,seat:'dev',
    tree:tree??{role:'dev',cwd:root,meta:root,branch:'fake',base:'1'.repeat(40)}}
}
export const seatEnv={[E+'_SOCKET']:'/fixture/socket',[E+'_PROJECT']:'p',[E+'_TASK']:'T',[E+'_TOKEN']:'fixture-only'}
// Speaks the Core's method names; `mode` alters or loses one reply.
export function core(mode={}) {
  const calls=[];let t,env
  const refused=kind=>Object.assign(Error(kind),{kind,notSent:true})
  return {calls,get env(){return env},get t(){return t},async call(m,p){
    calls.push([m,p])
    if(m==='terminal.run'){
      env=p.env;t={address:'t'+(18+calls.length),labels:p.labels,created_ms:123,argv:p.argv,cwd:p.cwd,
        state:'live',status:{state:'idle'},turn:4,reported:true,foreground:{cwd:p.cwd,name:'synthetic',argv:p.argv}}
      mode.after?.()
      if(mode.dropRun)throw Error('lost ACK')
      return {...t}
    }
    if(m==='terminal.get')return {...t,...mode.get}
    if(m==='terminal.list')return {terminals:t && Object.entries(p.labels??{}).every(([k,v])=>t.labels[k]===v)?[t]:[]}
    if(m==='terminal.send') {
      if(mode.refuse)throw refused('status_mismatch')
      if(mode.drop)throw Error('lost ACK')
      t.status={state:'working'};return {turn:t.turn,status:'idle',started:true}
    }
    throw Error('unexpected method')
  }}
}
