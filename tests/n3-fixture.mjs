import { STUCK } from './patience.mjs'
import assert from 'node:assert/strict'
import './own-home.mjs'
import http from 'node:http'
import { mkdtempSync,mkdirSync,readFileSync,rmSync } from 'node:fs'
import { join } from 'node:path'
import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { startHost } from '../core/host.mjs'
import { initProject } from '../core/host-store.mjs'
import { request } from '../core/murcott.mjs'
import { ENV_PREFIX } from '../mods/workbench/product.mjs'

export const cli=fileURLToPath(new URL('../core/murcott.mjs',import.meta.url))
export const daemon=fileURLToPath(new URL('../core/host.mjs',import.meta.url))
export const ORIG='本人原话：逐字保留 🍇\n  Keep these two spaces.'
export const RULE='必须比较同一份源码；不要把旁问当成裁决。'
export const spec=(message='source')=>({message,requirements:['R18 保留本人原话'],acceptance:['AC-11 Direct question'],
  worktree:'fixture-tree',base:'a'.repeat(40),checks:['node --test'],opinion:'可推翻：我猜不用看源码。'})
export function child(file,args,env,input='',cwd) {
  return new Promise(resolve=>{
    const p=execFile(process.execPath,[file,...args],{env,cwd,timeout:STUCK},(error,out,err)=>resolve({code:error?.code??0,out,err}))
    p.stdin.on('error',()=>{});p.stdin.end(input)
  })
}
export async function fixture(t,options={}) {
  const root=mkdtempSync('/tmp/m3-'),home=join(root,'home')
  mkdirSync(home,{mode:0o700})
  const data=join(root,'data');initProject(data,'p','owner');initProject(data,'other','owner2')
  let now=1000, host,owner
  const calls=new Map(),env={PATH:process.env.PATH,HOME:home}
  const adapters={deliver(x) {
    const list=calls.get(x.seat)??[];list.push(x);calls.set(x.seat,list)
    return x.bytes.length
  },...options.adapters}
  const restart=async()=>{
    if(host) await host.close()
    host=await startHost({root:data,adapters,clock:()=>now})
    owner=readFileSync(join(data,'host','owner-p.token'),'utf8').trim()
  }
  t.after(async()=>{try{await host?.close()}finally{rmSync(root,{recursive:true,force:true})}})
  await restart()
  const api=(method,path,body,token=owner)=>request(host.socket,token,method,path,body)
  const base='/v1/projects/p'
  const put=(id,kind,rest,task='T')=>api('POST',base+'/events',{id,kind,task,...rest})
  const dev=(id='d',job='j',seat='dev',gen=1)=>put(id,'dispatch',{job,seat,line:'build',rev:1,gen,role:'dev'})
  const deliver=(ref,seat,packet=spec())=>api('POST','/v1/dispatches/'+ref+'/deliver',{project:'p',task:'T',seat,packet})
  const token=seat=>calls.get(seat).at(-1).env[ENV_PREFIX+'_TOKEN']
  const cmd=(seat,args,input='',cwd)=>child(cli,args,{...env,...calls.get(seat).at(-1).env},input,cwd)
  async function seed() {
    await put('source','say',{scope:'main',text:ORIG})
    await put('privateChat','say',{scope:'aside',text:'Do not preload the entire chat.'})
    await put('r','rule',{prev:0,rev:1,void:[],ref:'source',text:RULE})
  }
  return {root,home,data,base,api,put,dev,deliver,calls,token,cmd,seed,restart,env,
    tick:n=>{now+=n},get socket(){return host.socket},get owner(){return owner}}
}
export function stream(socket,token,path,last) {
  return new Promise((yes,no)=>{
    const req=http.get({socketPath:socket,path,agent:false,headers:{Authorization:'Bearer '+token,
      ...(last===undefined?{}:{'Last-Event-ID':String(last)})}},res=>{
      if(res.statusCode!==200) {res.resume();no(Error('stream '+res.statusCode));return}
      res.setEncoding('utf8')
      let buf='',frames=[], waiter
      res.on('error',()=>{})
      res.on('data',s=>{buf+=s;let i
        while((i=buf.indexOf('\n\n'))>=0) {
          const data=buf.slice(0,i).split('\n').find(v=>v.startsWith('data: '))
          buf=buf.slice(i+2)
          if(data) frames.push(JSON.parse(data.slice(6)).event)
        }
        waiter?.()
      })
      const through=id=>new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{waiter=null;reject(Error('missing SSE fence: '+id))},STUCK)
        waiter=()=>{if(frames.some(e=>e.command.id===id)) {clearTimeout(timer);waiter=null;resolve([...frames])}}
        waiter()
      })
      yes({through,stop:()=>req.destroy(),closed:new Promise(resolve=>res.once('close',resolve))})
    })
    req.on('error',no)
  })
}
export async function ok(p) { const r=await p;assert.equal(r.code,0,r.err);return r.out }
