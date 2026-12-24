// Review notes are owner-authored evidence, not a judge, dispatch or receipt.
// The UI does not expose the checkout path. Use the same local dispatch route
// record the host uses and match it to Orca's exact local workspace path.
import {createHash} from 'node:crypto'
import {readFileSync,realpathSync} from 'node:fs'
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'

const digest=s=>createHash('sha256').update(s).digest('hex')
const key=s=>typeof s==='string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(s) && s!=='.' && s!=='..'
function route(root,project,ref) {
  if(!isAbsolute(root) || !key(project) || !key(ref))throw Error('invalid local route identity')
  const base=realpathSync(root), file=join(base,'projects',project,'dispatch',digest(ref),'route.json')
  // Never resolve a journal symlink into an unrelated directory.
  if(realpathSync(file)!==file)throw Error('invalid route path')
  return JSON.parse(readFileSync(file,'utf8'))
}
// `workspace` is a real path; a note may spell the same directory through a symlink.
// Compare the directories above the note, not the file: it may be deleted, or a link itself.
function notePath(workspace,path,canonical) {
  if(typeof path!=='string' || !path || /[\0\\]/.test(path))return null
  const full=resolve(workspace,path)
  const isWorkspace=dir=>{try {return dir===workspace || canonical(dir)===workspace} catch {return false}}
  let top=null
  for(let dir=dirname(full);;dir=dirname(dir)) {
    if(isWorkspace(dir))top=dir
    if(dir===dirname(dir))break
  }
  const rel=top && relative(top,full)
  if(!rel || /\s/.test(rel) || rel.length>512)return null
  return rel.split(sep).join('/')
}
export function reviewNotes({need,workspaceList,log,route:readRoute=route,canonical=realpathSync}) {
  let tail=Promise.resolve()
  async function deliver(event) {
    const host=await need()
    if(!host.root){log('review notes: no matching local host root');return}
    const listing=await workspaceList()
    const matches=listing.workspaces?.filter(w=>w.id===event.workspaceId && w.kind==='worktree' && w.hostId==='local')??[]
    if(listing.truncated!==false || matches.length!==1){log('review notes: no matching local workspace');return}
    const cwd=canonical(matches[0].path)
    const state=await host.get('/ui/state')
    const tasks=await Promise.all(state.tasks.map(async t=>({...t,...await host.get('/ui/tasks/'+encodeURIComponent(t.id))})))
    const known=new Set(tasks.flatMap(t=>t.cards.filter(c=>c.type==='counter').map(c=>c.id)))
    const targets=new Map()
    for(const t of tasks) {
      if(t.stage!=='working' && t.stage!=='deciding')continue
      for(const d of t.cards.filter(c=>c.type==='dispatch' && !c.earlier && c.stage!=='replaced')) {
        if(d.role==='dev' && !state.worktrees?.held?.some(h=>h.task===t.id && h.ref===d.id && h.seat===d.seat))continue
        if(d.role!=='dev' && d.role!=='review')continue
        const candidates=t.cards.filter(c=>c.type==='candidate' && c.verdict==null && c.actions?.includes('counter') &&
          (d.role==='dev' ? c.dispatch===d.id : c.cand===d.target))
        if(candidates.length!==1)continue
        let r
        try {
          r=await readRoute(host.root,state.project.id,d.id)
          if(r.project!==state.project.id || r.task!==t.id || r.ref!==d.id || r.seat!==d.seat ||
            r.gen!==d.gen || r.tree?.role!==d.role || canonical(r.tree.cwd)!==cwd)continue
        } catch(e) {log('review notes: route unavailable for '+d.id);continue}
        const cand=candidates[0].cand
        targets.set(JSON.stringify([t.id,cand]),{task:t.id,cand})
      }
    }
    if(targets.size!==1){log('review notes: no matching unique current candidate');return}
    const {task,cand}=[...targets.values()][0]
    const errors=[]
    const refused=(id,why)=>{log('review notes: '+id+': '+why.message);errors.push(why)}
    for(const note of event.notes??[]) {
      if(typeof note.id!=='string' || !note.id){refused('(no id)',Error('missing note id'));continue}
      // The host's write idempotency persists across worker restarts. Also skip
      // already recorded counter IDs before posting, regardless of candidate.
      const id='orca-note:'+digest(note.id)
      if(known.has(id))continue
      const path=notePath(cwd,note.filePath,canonical)
      if(!path || typeof note.body!=='string' || !note.body.trim() ||
        !Number.isSafeInteger(note.lineNumber) || note.lineNumber<0) {
        refused(note.id,Error('invalid counter location or body for '+note.id));continue
      }
      try {
        await host.post('/ui/tasks/'+encodeURIComponent(task)+'/counter',
          {id,cand,text:note.body,path,...(note.lineNumber>0?{line:note.lineNumber}:{})})
        known.add(id)
      } catch(e) {refused(note.id,e)}
    }
    // The valid notes are in. Say how many are not, and why, instead of reporting success.
    if(errors.length)throw new AggregateError(errors,errors.length+' of '+event.notes.length+
      ' review notes not recorded: '+[...new Set(errors.map(e=>e.message))].join('; '))
  }
  // An event callback may queue while a write is in flight; the next read sees
  // the durable counter written by the earlier callback.
  return event=>{
    const job=tail.then(()=>deliver(event))
    tail=job.catch(()=>{})
    return job
  }
}
