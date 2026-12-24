// Finds or starts the Murcott host and stays signed in to it. Without a word of Orca:
// `keep` is {get(), set(value)} for one private string.
import { spawn } from 'node:child_process'
import { closeSync,openSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { connect } from './murcott.mjs'

const START=fileURLToPath(new URL('./start.mjs',import.meta.url))
const code=url=>new URLSearchParams(new URL(url).hash.slice(1)).get('code')

export async function signIn(url,keep,more={},client=connect) { // the whole address; its code works once
  const host=client(new URL(url).origin);await host.login(code(url))
  await keep.set(JSON.stringify({origin:new URL(url).origin,cookie:host.cookie,...more}))
  return Object.assign(host,more)
}
// Its own process group: closing the app or resting the worker must not end work in progress.
function start(root,env) {
  return new Promise((yes,no)=>{
    const log=openSync(join(root,'host.log'),'a',0o600)
    const child=spawn('node',[START,root],{env,detached:true,stdio:['ignore','pipe',log]});closeSync(log)
    let out='';const late=setTimeout(()=>{child.kill();no(Error('Murcott 主機 20 秒內沒有啟動，見 '+join(root,'host.log')))},20000)
    child.on('error',e=>{clearTimeout(late);no(e)})
    child.on('exit',c=>{clearTimeout(late);no(Error(`Murcott 主機沒有啟動（結束碼 ${c}），見 ${join(root,'host.log')}`))})
    child.stdout.on('data',d=>{out+=d;if(!out.includes('\n')) return
      clearTimeout(late);child.stdout.destroy();child.unref();yes(JSON.parse(out.split('\n')[0]))})
  })
}
// The saved session first, then a new host. Sessions live in the memory of the host, so one that
// was restarted knows nobody. Two hosts cannot share ROOT: its lock refuses the second.
export async function attach(root,keep,env=process.env,{client=connect,launch=start}={}) {
  const was=JSON.parse(await keep.get() ?? 'null')
  if(was?.root===root) {
    const host=Object.assign(client(was.origin,{cookie:was.cookie}),{root,repo:was.repo})
    try {await host.get('/ui/state');return host} catch(e) {if(e.code!=='ECONNREFUSED' && e.status!==401) throw e}
  }
  const {url,repo}=await launch(root,env)
  return signIn(url,keep,{root,repo},client)
}
