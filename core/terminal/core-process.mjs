// Makes sure the terminal backend (the Core) of this app's own session runs, and tells
// where it listens. It outlives the host on purpose: nothing here stops it but stopCore.
import { execFile } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import net from 'node:net'
import { isAbsolute,join } from 'node:path'
import { coreSocket } from './herdr.mjs'

// `core_missing`: no executable. `core_timeout`: no answer in time. `core_failed`: the rest.
const fail=(kind,message)=>Object.assign(Error(message),{kind})

// Without a name of its own this would be the user's own backend.
function environment(session,env) {
  if(!/^[A-Za-z0-9_-][A-Za-z0-9._-]*$/.test(session)) throw fail('core_failed',`not a session name: ${JSON.stringify(session)}`)
  const {HC_SOCKET,...rest}=env // it would win over the session
  return {...rest,HC_SESSION:session}
}

// Where this session's Core said it listens. The file stays behind when a Core ends.
function announced(env) {
  const state=env.XDG_STATE_HOME || join(env.HOME || homedir(),'.local/state')
  try {
    const socket=readFileSync(join(state,'herdr-core',env.HC_SESSION,'core.lock'),'utf8')
    return isAbsolute(socket) ? socket : null
  } catch(e) {
    if(e.code==='ENOENT') return null
    throw fail('core_failed','the terminal backend\'s state cannot be read: '+e.message)
  }
}
const answers=socket=>new Promise(yes=>{
  const s=net.createConnection({path:socket})
  s.once('connect',()=>{s.destroy();yes(true)});s.once('error',()=>yes(false))
})
// Looks without starting anything, which the backend's own commands cannot do.
async function running(env,left) {
  const socket=announced(env)
  if(!socket || !await answers(socket)) return null
  try {
    const after=(ms,over)=>{const t=setTimeout(over,Math.min(ms,left()));return ()=>clearTimeout(t)}
    return {socket,pid:(await coreSocket(socket,{after}).call('server.status')).pid}
  } catch(e) {
    if(left()<=0) throw late()
    if (e.message === 'Core deadline') throw late()
    throw fail('core_failed','the terminal backend listens but does not answer properly: '+e.message)
  }
}
const late=()=>fail('core_timeout','the terminal backend did not answer in time')

// What one `server ... --json` command came to: its result, or an error with a kind.
export function outcome(error,stdout,stderr) {
  if(error?.code==='ENOENT' || error?.code==='EACCES') return fail('core_missing','the terminal backend is not there or cannot be run: '+error.path)
  if(error?.killed) return late()
  if(error) {
    let said
    try {said=JSON.parse(stderr).error} catch {}
    return fail('core_failed','the terminal backend did not start: '+
      (said?.message ? said.message+(said.hint ? ` (${said.hint})` : '') : stderr.trim().slice(-500) || error.message))
  }
  try {
    const result=JSON.parse(stdout)
    if(result && typeof result==='object') return result
  } catch {}
  return fail('core_failed','the terminal backend gave an answer that is not understood')
}
function command(bin,args,env,ms) {
  return new Promise((yes,no)=>{
    if(ms<=0) return no(late())
    const p=execFile(bin,['server',...args,'--json'],{env,cwd:'/',timeout:ms,killSignal:'SIGKILL'},(error,stdout,stderr)=>{
      const r=outcome(error,stdout,stderr)
      r instanceof Error ? no(r) : yes(r)
    })
    p.stdin.end()
  })
}
// A `socket` line in the backend's config file, which all sessions share, sends every
// session to one Core: the user's own, perhaps.
const foreign=()=>fail('core_failed','another session of the terminal backend answers here; is `socket` set in herdr-core/config.toml?')

// The Core of this session, {socket, pid}, or null. Starts nothing.
export async function findCore({session='murcott',env=process.env,timeoutMs=45000}={}) {
  const own=environment(session,env),end=performance.now()+timeoutMs
  return running(own,()=>Math.ceil(end-performance.now()))
}

export async function ensureCore({bin,session='murcott',env=process.env,timeoutMs=45000}) {
  const own=environment(session,env),end=performance.now()+timeoutMs,left=()=>Math.ceil(end-performance.now())
  const before=await running(own,left)
  if(before) return {socket:before.socket,started:false}
  // `status` starts a Core that is not running, with the environment of the user's login
  // shell. `start` would give every terminal this process's environment instead, and an
  // app opened from the Finder has next to none.
  const {pid}=await command(bin,['status'],own,left())
  const now=await running(own,left)
  if(!now || now.pid!==pid) throw foreign()
  return {socket:now.socket,started:true}
}

// Ends the Core and every program in its terminals. False when none was running.
export async function stopCore({bin,session='murcott',env=process.env,timeoutMs=45000}) {
  const own=environment(session,env),end=performance.now()+timeoutMs,left=()=>Math.ceil(end-performance.now())
  const now=await running(own,left)
  if(!now) return false
  // The command goes by the config file, not by who runs. Ask first whom it would stop.
  if((await command(bin,['status'],own,left())).pid!==now.pid) throw foreign()
  return (await command(bin,['stop'],own,left())).stopped===true
}
