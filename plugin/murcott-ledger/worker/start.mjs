// Starts the Murcott host of one data directory. usage: node start.mjs ROOT
// The terminals are whatever ROOT/app.json says; for a running Orca see docs/orca-backend.md.
// Prints one line, {url, repo}. The code in the address works once and is stored nowhere.
import { readFileSync,realpathSync } from 'node:fs'
import { join,resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startApp } from '../../../core/app.mjs'

export async function startConfigured(root,{read=readFileSync,start=startApp}={}) {
  root=resolve(root)
  const {project,terminal}=JSON.parse(read(join(root,'app.json'),'utf8'))
  // With Orca the seats log in under terminal.home, so their sessions are read there too.
  const home=terminal?.backend==='orca' ? terminal.home : null
  const app=await start({root,...(home ? {homes:{claude:join(home,'.claude','projects'),codex:join(home,'.codex','sessions')}} : {})})
  return {app,url:app.url,repo:project.repo}
}

// Node 24 point releases without import.meta.main need a canonical path check.
const isMain=import.meta.main ?? (()=>{
  if(!process.argv[1]) return false
  try {return realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url))} catch {return false}
})()
if(isMain) {
  try {
    const {app,url,repo}=await startConfigured(process.argv[2]??'')
    process.stdout.write(JSON.stringify({url,repo})+'\n')
    const stop=()=>app.close().finally(()=>process.exit())
    process.once('SIGINT',stop);process.once('SIGTERM',stop)
  } catch(e) {console.error(e.message);process.exit(1)}
}
