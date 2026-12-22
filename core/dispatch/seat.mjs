import { randomUUID } from 'node:crypto'
import { realpathSync } from 'node:fs'
import { main, request } from '../murcott.mjs'
import { ENV_PREFIX as E } from '../../mods/workbench/product.mjs'
import { inspectCandidate } from './workspace.mjs'

// The launcher puts only this bin/ first in the seat's PATH. No alias, hook or global install.
export async function seatCommand(args,env=process.env,cwd=process.cwd()) {
  if(args[0]!=='candidate') return main(args,env)
  const val=k=>env[E+'_'+k], task=val('TASK'),socket=val('SOCKET'),token=val('TOKEN'),project=val('PROJECT')
  const valid=s=>typeof s==='string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(s) && s!=='.' && s!=='..'
  if(!socket || !token || ![project,task,val('MACHINE')].every(valid)) throw Error('explicit seat identity required')
  if(!args.slice(1).join(' ').trim() || !val('WORKTREE') || realpathSync(cwd)!==val('WORKTREE')) throw Error('candidate needs the assigned writer checkout and a note')
  const base='/v1/projects/'+encodeURIComponent(project)
  const {context:c}=await request(socket,token,'GET',base+'/packet')
  if(c.task!==task || ![c.seat,c.job,c.ref].every(valid))throw Error('live dispatch required')
  const e=inspectCandidate({cwd:val('WORKTREE'),branch:val('BRANCH'),meta:val('META')})
  // Use precisely the inspected commit, not a second HEAD read in another command.
  const note=JSON.stringify({v:1,machine:val('MACHINE'),commit:e.commit,dirty:e.dirty,label:e.label})
  return request(socket,token,'POST',base+'/events',{id:val('EVENT_ID')??randomUUID(),
    task,kind:'candidate',seat:c.seat,job:c.job,rev:c.rev,gen:c.gen,ref:c.ref,cand:e.commit,
    text:args.slice(1).join(' ')+'\nN7 '+note})
}
