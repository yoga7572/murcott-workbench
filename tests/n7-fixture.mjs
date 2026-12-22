import { execFileSync } from 'node:child_process'
import { mkdirSync,mkdtempSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { prepareWriter } from '../core/dispatch/workspace.mjs'
import { ENV_PREFIX as E } from '../mods/workbench/product.mjs'

export const identity={project:'p',task:'T',actor:'owner'}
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
  const spool=join(root,'seat-packets');mkdirSync(spool,{mode:0o700})
  return {project:'p',task:'T',owner:'owner',ref:'d',job:'j',line:'build',gen:1,rev:1,seat:'dev',
    machine:'local',tree:tree??{role:'dev',cwd:root,meta:root,branch:'fake',base:'1'.repeat(40)},
    spool,visibleSpool:spool,argv:['/synthetic','a'],foreground:'synthetic',foregroundArgv:['/synthetic','a'],
    path:'/usr/bin:/bin',timeout:1}
}
export const lease=async()=>({exclusive:true,assertClear:()=>true,release(){}})
export const payload=r=>({identity,seat:r.seat,ref:r.ref,bytes:Buffer.from('原话 🍇\n'),
  env:{[E+'_SOCKET']:'/fixture/socket',[E+'_PROJECT']:'p',[E+'_TASK']:'T',[E+'_TOKEN']:'fixture-only'}})
export function fake(mode={}) {
  const calls=[];let t,env
  return {calls,get env(){return env},get t(){return t},async call(m,p){
    calls.push([m,p])
    if(m==='terminal.run'){
      if(mode.taken)throw Error('name_taken')
      env=p.env;t={address:(p.on?p.on+'/':'')+'t19',labels:p.labels,created_ms:123,argv:p.argv,cwd:p.cwd,
        state:'live',status:{state:'idle'},turn:4,reported:true,foreground:{cwd:p.cwd,name:'synthetic',argv:p.argv}}
      return {...t}
    }
    if(m==='terminal.get'){
      if(mode.offline)throw Error('unavailable')
      return {...t,...mode.get}
    }
    if(m==='terminal.send') {
      if(mode.drop)throw Error('lost ACK')
      return {turn:4,status:'idle',started:true,...mode.sent}
    }
    if(m==='terminal.wait'){
      const w={ended:true,reason:'status',status:'done',terminal:t.address,turn:5,...mode.wait}
      t.turn=w.turn;t.status={state:w.status};return w
    }
    throw Error('unexpected method')
  }}
}
