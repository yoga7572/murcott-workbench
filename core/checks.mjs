import { execFileSync,spawn } from 'node:child_process'
import { createHash,randomUUID } from 'node:crypto'
import { closeSync,existsSync,fsyncSync,mkdirSync,mkdtempSync,openSync,readFileSync,realpathSync,rmSync,writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stripVTControlCharacters } from 'node:util'
import { privateDir } from './host-store.mjs'
import { after as wait } from './after.mjs'
import { branchTip,exportCommit,inspectCandidate,markedProblem,folderId,sameId } from './dispatch/workspace.mjs'
import { note } from './ui/cards.mjs'
import { isCommit } from './ui/diff.mjs'
import { redact } from './ui/files.mjs'

export const TAIL=4000
const KEPT=16*1024 // more than is shown, so a secret is masked before it is cut
function tailOf(buf,cut) {
  const text=redact(stripVTControlCharacters(buf.toString('utf8')))
  if(!cut && text.length<=TAIL) return text
  const end=text.slice(-TAIL), line=end.indexOf('\n')
  return line<0 || line===end.length-1 ? end : end.slice(line+1) // from the start of a line
}
// One command in its own process group. Both streams go through one pipe, so the
// order, the length and the hash are those of what was really printed.
function runOne(command,{cwd,env,seconds,signal,after}) {
  return new Promise((yes,no)=>{
    const from=performance.now(), sum=createHash('sha256')
    let bytes=0, kept=Buffer.alloc(0), timeout=false, ms=0, letGo=()=>{}
    const c=spawn('/bin/sh',['-c','exec /bin/sh -c "$1" 2>&1','sh',command],{cwd,env,detached:true,stdio:['ignore','pipe','ignore']})
    const stop=()=>{try {process.kill(-c.pid,'SIGKILL')} catch {}}
    const cancel=after(seconds*1000,()=>{timeout=true;stop()})
    signal.addEventListener('abort',stop)
    const over=()=>{cancel();signal.removeEventListener('abort',stop)}
    c.stdout.on('data',d=>{bytes+=d.length;sum.update(d);kept=Buffer.concat([kept,d]).subarray(-KEPT)})
    c.on('error',e=>{over();no(e)})
    c.on('exit',()=>{
      ms=Math.round(performance.now()-from);over();stop() // whatever it left running in the background
      letGo=after(1000,()=>c.stdout.destroy()) // a program that left the group may still hold the pipe
    })
    c.on('close',(exit,sig)=>{letGo();signal.aborted ? no(signal.reason) :
      yes({command,exit,signal:sig,timeout,ms,tail:tailOf(kept,bytes>kept.length),bytes,sha256:sum.digest('hex')})})
  })
}
function remove(root) {
  try {rmSync(root,{recursive:true,force:true})}
  catch {execFileSync('/bin/chmod',['-R','u+rwx',root],{stdio:'ignore'});rmSync(root,{recursive:true,force:true})}
}
// Runs the commands one after the other in a fresh copy of the commit and removes
// the copy. A failed command does not stop the next one. The programs get no
// variable of this process: no seat credential, no login, an empty home.
export async function runChecks({repo,commit,commands,path,seconds,signal,after=wait,progress=()=>{}}) {
  const root=realpathSync(mkdtempSync(join(tmpdir(),'murcott-check-')))
  try {
    const cwd=join(root,'tree'), home=join(root,'home'), results=[]
    mkdirSync(home,{mode:0o700})
    await exportCommit(repo,commit,cwd)
    const env={PATH:path,HOME:home,TMPDIR:tmpdir(),LANG:'en_US.UTF-8'}
    for(const command of commands) {
      signal.throwIfAborted();progress(results.length)
      results.push(await runOne(command,{cwd,env,seconds,signal,after}))
    }
    return results
  } finally {remove(root)}
}

// The host's own checks of delivered candidates, one at a time. The commands come
// from the owner's dispatch in the ledger and from nowhere else; what happened goes
// back into the ledger. A separate observation is keyed by the exact check event.
export function createChecks({repo,ledger,fleet,released=()=>false,releasedByOlder=()=>false,path,auto,seconds,changed,after,journal=null}) {
  const queue=new Map(), tried=new Set(), stop=new AbortController()
  const dir=join(ledger.dir,'check-observations')
  const key=id=>join(dir,createHash('sha256').update(id).digest('hex'))
  function atFinish(id) {
    if(!id) return null
    try {const s=readFileSync(key(id),'utf8');return ['matches','released','unreadable','commit_missing','not_head','dirty'].includes(s) ? s : null}
    catch {return null}
  }
  let working=Promise.resolve()
  // Why this candidate cannot be checked, or null. The seat's word is enough to
  // refuse. To accept, the host looks at the checkout itself.
  function obstacle(c,dispatch) {
    if(!isCommit(repo,c.cand)) return 'commit_missing'
    const said=note(c.text).dirty, tree=fleet.route(dispatch.id)?.tree
    if(!tree) return 'unreadable'
    try {
      // A released checkout was clean, and its branch still says where it stood.
      const gone=released(tree,dispatch.id,c.cand), here=!gone && existsSync(tree.cwd)
      if(!here && !gone && releasedByOlder(tree,dispatch.id)) return 'released_by_older'
      if(!here && (!gone || said!==false)) return 'unreadable'
      if(here && tree.identity && !sameId(folderId(tree.cwd),tree.identity)) return 'unreadable'
      const now=here ? inspectCandidate(tree) : {commit:branchTip(tree),dirty:false}
      // A seat can name any commit. Only the one its work stands at is the work.
      return now.commit!==c.cand ? 'not_head' : said===true || now.dirty || (here && markedProblem(tree.cwd)) ? 'dirty' : null
    } catch {return 'unreadable'}
  }
  async function run({c,dispatch,start}) {
    const live=queue.get(c.id)
    let found
    try {
      const reason=obstacle(c,dispatch)
      found=reason ? {reason} : {results:await runChecks({repo,commit:c.cand,commands:dispatch.checks,path,seconds,after,
        signal:stop.signal,progress(n) {live.state='running';live.done=n;changed()}})}
    } catch {found={reason:'host_error'}}
    if(stop.signal.aborted) return
    const id=live.event
    if(found.results) {
      let observation='unreadable'
      try {observation=obstacle(c,dispatch) ?? (released(fleet.route(dispatch.id).tree,dispatch.id,c.cand) ? 'released' : 'matches')} catch {}
      // Missing side data is unknown; it must not discard the commit's actual result.
      try {
        privateDir(dir);writeFileSync(key(id),observation,{flag:'wx',mode:0o600,flush:true})
        const fd=openSync(dir,'r');try {fsyncSync(fd)} finally {closeSync(fd)}
      } catch {}
    }
    ledger.append({id,task:c.task,kind:'check',rev:c.rev,gen:c.gen,job:c.job,seat:c.seat,cand:c.cand,
      ref:c.id,start,...found})
  }
  function add(c,dispatch,start,request,digest) {
    if(queue.has(c.id) || stop.signal.aborted) return false
    // Reserve the result id before queuing any command. Only that event in the ledger proves completion.
    const event=randomUUID()
    journal?.putCheckRun({task:c.task,candidate:c.id,event,request,digest})
    queue.set(c.id,{state:'queued',done:0,event});tried.add(c.id)
    working=working.then(()=>stop.signal.aborted ? null : run({c,dispatch,start})).catch(()=>{})
      .finally(()=>{queue.delete(c.id);changed()})
    changed();return true
  }
  return {add,atFinish,
    state:id=>queue.get(id) ?? null,
    interrupted(candidate,latest) {
      const event=journal?.latestRun(candidate)
      return !!event && !queue.has(candidate) && event!==latest
    },
    // Finds deliveries nobody has checked yet, also those from before a restart.
    scan(view) {
      if(!auto) return
      const live=new Set(view.lines.filter(l=>!l.voided).map(l=>l.job)), jobs=new Map()
      for(const {command:c} of view.history) {
        if(c.kind==='dispatch') jobs.set(c.job,{dispatch:c})
        else if(['candidate','receipt','judge','check'].includes(c.kind)) jobs.get(c.job)[c.kind]=c
      }
      for(const [job,j] of jobs) if(live.has(job) && j.dispatch.checks && j.receipt?.work==='DONE' && !j.judge && !j.check &&
        j.candidate && !tried.has(j.candidate.id) && !journal?.latestRun(j.candidate.id)) add(j.candidate,j.dispatch,'auto')
    },
    close() {stop.abort(Error('closing'));return working}}
}
