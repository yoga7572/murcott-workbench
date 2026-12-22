import { execFile } from 'node:child_process'
import { accessSync,constants,lstatSync,realpathSync,statSync } from 'node:fs'
import { basename,delimiter,isAbsolute,join } from 'node:path'
import { ENV_PREFIX as E } from '../mods/workbench/product.mjs'
import { after as wait } from './after.mjs'
import { quoted,refusal } from './refusals.mjs'

// What must be true before work can be handed over. Each problem is found here, before
// anything is written, with the code the page translates and, where one command repairs
// it, that command. Nothing here changes a folder that Murcott did not make.
export function parentProblem(path) {
  const st=lstatSync(path,{throwIfNoEntry:false}), is=(code,message,fix=null)=>refusal(409,code,message+': '+path,{path,fix})
  if(!st) return is('parent_missing','the folder for working copies does not exist','mkdir -p -m 700 '+quoted(path))
  if(!st.isDirectory() || realpathSync(path)!==path) return is('parent_not_directory','the place for working copies is not a plain folder')
  if(st.uid!==process.getuid()) return is('parent_not_owned','the folder for working copies belongs to another user')
  const fix='chmod 700 '+quoted(path)
  if(st.mode & 0o077) return is('parent_not_private','private directory required',fix)
  try {if((st.mode & 0o300)!==0o300) throw Error();accessSync(path,constants.W_OK | constants.X_OK)}
  catch {return is('parent_not_private','the private folder must be writable and searchable by its owner',fix)}
  return null
}

const runs=p=>{try {accessSync(p,constants.X_OK);return statSync(p).isFile()} catch {return false}}
// The program behind `/usr/bin/env -u NAME NAME=value program`. Null: written in a way
// this does not read, so nothing is claimed about it.
export function programOf({command,path}) {
  let i=0
  if(basename(command[0])==='env') for(i=1;i<command.length;) {
    const set=/^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/.exec(command[i])
    if(command[i]==='-u') i+=2
    else if(set) {if(set[1]==='PATH') path=set[2];i++}
    else break
  }
  const name=command[i];if(!name || name.startsWith('-')) return null
  const file=isAbsolute(name) ? name : path.split(delimiter).map(d=>join(d,name)).find(runs)
  return {index:i,name,file:file && runs(file) ? file : null}
}
export function cliProblem(seat) {
  if(!runs(seat.command[0])) return refusal(409,'seat_cli_missing','no program at '+seat.command[0],{seat:seat.name,path:seat.command[0]})
  const p=programOf(seat)
  return p && !p.file ? refusal(409,'seat_cli_missing','no program at '+p.name,{seat:seat.name,path:p.name}) : null
}

// Codex filters the environment of the commands it runs, by the person's own settings.
// Without these four a seat can work but never report. `codex sandbox` runs one command
// under those same settings, without a model and without a session. It prints names only.
const NEED=['PROJECT','SOCKET','TASK','TOKEN'].map(k=>E+'_'+k)
const SAME=['-c','--config','-p','--profile','--enable','--disable']
export async function envProblem(seat,{ms=15000,after=wait}={}) {
  const p=programOf(seat);if(!p?.file || !/^codex(?:$|[-.])/.test(basename(p.name))) return null
  const rest=seat.command.slice(p.index+1), same=[]
  for(let i=0;i<rest.length;i++) {
    if(SAME.includes(rest[i])) same.push(rest[i],rest[++i]??'')
    else if(/^--(?:config|profile|enable|disable)=|^-[cp]./.test(rest[i])) same.push(rest[i])
  }
  const [file,...args]=[...seat.command.slice(0,p.index+1),'sandbox',...same,'--','/bin/sh','-c',
    'echo asked; echo '+NEED.map(n=>'${'+n+':+'+n+'}').join(' ')]
  const out=await new Promise(yes=>{
    const c=execFile(file,args,{cwd:'/',maxBuffer:65536,
      env:{...process.env,PATH:seat.path,...Object.fromEntries(NEED.map(n=>[n,'probe']))}},(e,out)=>{cancel();yes(e ? null : out)})
    // What it started may still hold the pipes, so nothing is waited for.
    const cancel=after(ms,()=>{c.kill('SIGKILL');c.stdout?.destroy();c.stderr?.destroy();yes(null)})
    c.stdin?.end()
  })
  const seen=out?.split(/\s+/);if(!seen?.includes('asked')) return {code:'seat_env_unknown',detail:{seat:seat.name}}
  const missing=NEED.filter(n=>!seen.includes(n))
  return missing.length ? refusal(409,'seat_env_blocked','the settings of this CLI keep '+missing.join(', ')+' from its commands',
    {seat:seat.name,missing:missing.join(', ')}) : null
}
