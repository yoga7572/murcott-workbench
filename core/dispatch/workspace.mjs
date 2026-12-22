import { execFile,execFileSync } from 'node:child_process'
import { appendFileSync, chmodSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { createHash } from 'node:crypto'
import { promisify } from 'node:util'
import { refusal } from '../refusals.mjs'

const ok = (v,m) => { if (!v) throw Error(m) }
const hash = s => /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s)
const canonical = p => typeof p==='string' && isAbsolute(p) && resolve(p)===p && !/[\x00-\x1f\x7f]/.test(p)
export function directory(p) {
  ok(canonical(p) && realpathSync(p)===p && lstatSync(p).isDirectory(),'canonical directory required')
  return p
}
export function privateDir(p) {
  directory(p)
  const st=lstatSync(p)
  ok(st.uid===process.getuid() && !(st.mode & 0o077),'private directory required')
  return p
}
// A trusted local repository, no shell, inherited Git credentials, lazy fetch or hooks.
const gitCall=(cwd,args)=>[['--no-replace-objects','-c','core.hooksPath=/dev/null',
  '-c','core.fsmonitor=false','-c','protocol.allow=never','-C',cwd,...args],{
  env:{PATH:'/usr/bin:/bin',LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
    GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0'},
  timeout:30000,maxBuffer:16*1024*1024}]
export function git(cwd,args,more={}) {
  const [argv,options]=gitCall(cwd,args)
  return execFileSync('git',argv,{...options,...more,stdio:[more.input===undefined ? 'ignore' : 'pipe','pipe','pipe']})
}
const run=promisify(execFile)
// The files of one commit, exactly, in the new directory `dir`. A .gitattributes in
// the commit could leave files out of an archive (export-ignore) or rewrite them. Only
// info/attributes outranks it, so the archive is made in an empty repository that
// borrows the objects and has its own; the real repository is only read.
export async function exportCommit(repo,commit,dir) {
  ok(hash(commit),'exact commit required')
  const objects=word(repo,'rev-parse','--path-format=absolute','--git-path','objects')
  const format=word(repo,'rev-parse','--show-object-format')
  const bare=dir+'.git', tar=dir+'.tar', limit=o=>({...o,timeout:120000})
  try {
    git('/',['init','-q','--bare','--template=','--object-format='+format,bare])
    for(const d of ['objects/info','info']) mkdirSync(join(bare,d),{recursive:true})
    writeFileSync(join(bare,'objects/info/alternates'),objects+'\n')
    writeFileSync(join(bare,'info/attributes'),'* -export-ignore -export-subst -text -eol -ident -filter -working-tree-encoding\n')
    const [argv,options]=gitCall(bare,['archive','--format=tar','--output='+tar,commit])
    await run('git',argv,limit(options))
    mkdirSync(dir,{mode:0o700})
    await run('tar',['-xf',tar,'-C',dir],limit({env:options.env}))
  } finally {for(const p of [tar,bare]) rmSync(p,{recursive:true,force:true})}
}
const word=(d,...args)=>git(d,args).toString('utf8').trim()
const head=d=>word(d,'rev-parse','--verify','HEAD^{commit}')
export const branchTip=({repo,branch})=>word(repo,'rev-parse','--verify','refs/heads/'+branch+'^{commit}')
const st=p=>lstatSync(p,{throwIfNoEntry:false})
const exactMeta=(cwd,meta)=>st(join(cwd,'.meta'))?.isSymbolicLink() &&
  readlinkSync(join(cwd,'.meta'))===meta && realpathSync(join(cwd,'.meta'))===meta
export function inspectCandidate({cwd,branch,meta},expected=null) {
  directory(cwd);directory(meta)
  ok(word(cwd,'rev-parse','--show-toplevel')===cwd &&
    word(cwd,'symbolic-ref','--short','HEAD')===branch,'wrong worktree or branch')
  const commit=head(cwd)
  ok(hash(commit),'bad HEAD')
  // Compare bytes (not quoted pathnames). Never drop a tracked or substituted .meta.
  const status=git(cwd,['status','--porcelain=v1','-z','--untracked-files=all','--ignore-submodules=none'])
  const linked=exactMeta(cwd,meta)
  const onlyLink=status.equals(Buffer.from('?? .meta\0'))
  const dirty=!linked || (status.length>0 && !onlyLink)
  ok(head(cwd)===commit && word(cwd,'symbolic-ref','--short','HEAD')===branch,'checkout changed during probe')
  return {commit,dirty,label:dirty?'uncommitted changes':'clean commit',
    sameCleanCommit:expected!==null && expected===commit && !dirty}
}
// Without this a seat's ordinary `git add -A` commits the link into its candidate.
// info/exclude is local to this clone and never part of a commit.
function excludeMeta(cwd) {
  try {git(cwd,['check-ignore','-q','--no-index','--','.meta']);return} catch(e) {if(e.status!==1) throw e}
  const file=word(cwd,'rev-parse','--path-format=absolute','--git-path','info/exclude')
  mkdirSync(dirname(file),{recursive:true})
  appendFileSync(file,'\n/.meta\n')
}
// resume:true finishes a preparation of the same plan that was cut short.
export function prepareWriter({repo,parent,leaf,branch,base,meta,resume=false}) {
  directory(repo);privateDir(parent);directory(meta)
  ok(/^[a-zA-Z0-9_-]{1,80}$/.test(leaf) && typeof branch==='string' &&
    /^[a-zA-Z0-9][a-zA-Z0-9_./-]{0,120}$/.test(branch) && hash(base),'invalid checkout plan')
  ok(word(repo,'rev-parse','--show-toplevel')===repo && word(repo,'rev-parse','--verify',base+'^{commit}')===base,'unavailable base')
  git(repo,['check-ref-format','--branch',branch])
  ok(!git(repo,['ls-tree','-z',base,'--','.meta']).length,'base owns .meta')
  const cwd=join(parent,leaf)
  ok(resume || !st(cwd),'worktree path already occupied')
  const made=resume && word(repo,'for-each-ref','--format=%(objectname)','refs/heads/'+branch)===base
  // Git arbitrates existing/live branches across competing processes; never --force/-B/remove.
  if(!st(cwd)) git(repo,made ? ['worktree','add','--',cwd,branch] : ['worktree','add','-b',branch,'--',cwd,base])
  chmodSync(cwd,0o700) // Git makes it as open as the umask allows
  excludeMeta(cwd)
  if(!st(join(cwd,'.meta'))) symlinkSync(meta,join(cwd,'.meta'))
  const plan={role:'dev',repo,cwd,branch,base,meta,identity:folderId(cwd)}
  ok(inspectCandidate(plan,base).sameCleanCommit,'unexpected checkout content')
  return Object.freeze(plan)
}
// The next round of the same line goes on where the last one stopped, with whatever it left there.
export function continueWriter(tree,base) {
  const {cwd,branch,meta}=tree
  ok(hash(base) && word(directory(cwd),'rev-parse','--show-toplevel')===cwd &&
    word(cwd,'symbolic-ref','--short','HEAD')===branch,'the working copy is no longer on its own branch')
  excludeMeta(cwd)
  if(!st(join(cwd,'.meta'))) symlinkSync(directory(meta),join(cwd,'.meta'))
  return Object.freeze({...tree,base})
}
const names=(cwd,...args)=>git(cwd,['ls-files','-z',...args],{maxBuffer:256*1024*1024}).toString('utf8').split('\0').filter(Boolean)
// Why this working copy cannot go: what is in it and in no commit. Null when there is nothing.
// Git says nothing about a changed file that is marked assume-unchanged (a small letter
// in this list) or skip-worktree (S). Any seat can set such a mark, so a mark is enough.
export function unsaved(tree) {
  const {cwd}=tree;let dirty=true
  try {dirty=inspectCandidate(tree).dirty} catch {}
  if(dirty) return refusal(409,'tree_dirty','the working copy holds changes that are in no commit, or is not on its own branch',{path:cwd})
  return markedProblem(cwd)
}
export function markedProblem(cwd) {
  // Read the stored flags, not Git's in-memory repair of a vivified sparse path.
  const rows=git(cwd,['-c','core.sparseCheckout=false','ls-files','-z','-v'],{maxBuffer:256*1024*1024})
    .toString('utf8').split('\0').filter(r=>/^[a-zS] /.test(r))
  const omitted=p=>{
    if(p.includes('\uFFFD')) return false // Cannot name this byte path unambiguously.
    let at=cwd
    for(const part of p.split('/')) {
      at=join(at,part);const s=st(at)
      if(!s) return true
      if(!s.isDirectory()) return false
    }
    return false
  }
  const absent=rows.filter(r=>r.startsWith('S ') && omitted(r.slice(2))).map(r=>r.slice(2))
  let allowed=new Set()
  if(absent.length) try {
    if(word(cwd,'config','--bool','core.sparseCheckout')==='true' &&
      st(word(cwd,'rev-parse','--path-format=absolute','--git-path','info/sparse-checkout'))?.isFile()) {
      const included=new Set(git(cwd,['sparse-checkout','check-rules','-z'],{input:absent.join('\0')+'\0',maxBuffer:256*1024*1024})
        .toString('utf8').split('\0'))
      allowed=new Set(absent.filter(p=>!included.has(p)))
    }
  } catch {} // Missing rule support or unverifiable configuration: keep the marks.
  const marked=rows.filter(r=>!r.startsWith('S ') || !allowed.has(r.slice(2))).map(r=>r.slice(2))
  return marked.length ? refusal(409,'tree_marked','Git was told not to report changes of '+marked.length+' file(s) in this working copy',
    {path:cwd,n:marked.length,file:marked[0]}) : null
}
const filesIn=dir=>readdirSync(dir,{withFileTypes:true}).reduce((n,e)=>n+(e.isDirectory() ? filesIn(join(dir,e.name)) : 1),0)
// Files Git ignores, without our own link. A repository inside is one name that ends in a slash.
export const ignoredFiles=cwd=>names(cwd,'--others','--ignored','--exclude-standard').filter(p=>p!=='.meta')
  .reduce((n,p)=>n+(p.endsWith('/') ? filesIn(join(cwd,p)) : 1),0)
// Gives the copy of a developer to the recycle area. The looks before it are there to stop
// what is plainly unfinished. They cannot find everything, and need not: nothing is deleted.
export function removeWriter(tree,agreed,recycle,source={}) {
  const {role,cwd}=tree
  ok(role==='dev','not a working copy of a developer')
  const why=unsaved(tree);if(why) throw why
  const n=ignoredFiles(cwd)
  if(n>agreed) throw refusal(409,'ignored_files',n+' file(s) that Git ignores are in no commit',{path:cwd,n})
  return recycle.take(tree,source)
}
// What Git keeps for the linked working copy that was at `cwd`, found by its own note.
function adminOf(repo,cwd) {
  const all=join(word(repo,'rev-parse','--path-format=absolute','--git-common-dir'),'worktrees')
  return (st(all) ? readdirSync(all) : []).map(n=>join(all,n)).find(d=>{
    try {return resolve(d,readFileSync(join(d,'gitdir'),'utf8').trim())===join(cwd,'.git')} catch {return false}
  })
}
// Ends the registration of a folder that has already moved away; the branch stays. With the
// folder gone Git deletes only its own notes. Those hold the repositories of initialized
// submodules, with commits that may be nowhere else, so they move to `keep` first.
export function forgetWriter(repo,cwd,keep,rename=renameSync,fallback=null) {
  const admin=adminOf(repo,cwd);if(!admin) return
  const modules=join(admin,'modules'), had=!!st(modules)
  let dest=keep
  if(had) try {rename(modules,keep)} catch(e) {
    if(e.code!=='EXDEV' || !fallback) throw e
    // Keep Git's module stores whole, on their original filesystem.
    dest=fallback(modules)
    try {renameSync(modules,dest)} catch(e) {
      if(e.code==='EXDEV') throw refusal(409,'recycle_elsewhere','the Git module store cannot move to the recovery directory',{path:modules,to:dest})
      throw e
    }
  }
  try {git(repo,['worktree','remove','--',cwd])} catch(e) {if(had) (dest===keep ? rename : renameSync)(dest,modules);throw e}
}
// Both ends of Git's linked-worktree registration must name these exact folders.
export function movedWriter(repo,from,to) {
  try {
    const admin=adminOf(directory(repo),from)
    return !st(from) && !!admin && readFileSync(join(directory(to),'.git'),'utf8').trim()==='gitdir: '+admin
  } catch {return false}
}
// Pin commits that would otherwise lose the last reflog or per-worktree reference.
export function pinHistory(tree,id) {
  const {cwd}=tree, refs='refs/murcott/recovered/'+id+'/'
  const log=word(cwd,'reflog','show','--format=%H','HEAD').split('\n').filter(Boolean)
  const local=word(cwd,'for-each-ref','--format=%(objectname) %(refname)','refs/worktree').split('\n').filter(Boolean)
  const lines=[...new Set([head(cwd),...log])].map(h=>'update '+refs+'head/'+h+' '+h)
  for(const row of local) {const [h,r]=row.split(' ');lines.push('update '+refs+'local/'+r.slice(14)+' '+h)}
  git(cwd,['update-ref','--stdin'],{input:lines.join('\n')+'\n',stdio:['pipe','pipe','pipe']})
}
const partial=leaf=>'.'+leaf+'.partial'
// How an export compares with the commit: whole, part (only files of ours, not all complete), other.
function compare(cwd,files) {
  let same=0, foreign=false
  const walk=dir=>{for(const e of readdirSync(join(cwd,dir),{withFileTypes:true})) {
    const p=dir+e.name
    if(e.isDirectory()) walk(p+'/')
    else if(!e.isFile() || !files.has(p)) foreign=true
    else if(readFileSync(join(cwd,p)).equals(files.get(p))) same++
  }}
  walk('')
  return foreign ? 'other' : same===files.size ? 'whole' : 'part'
}
function discard(cwd) { // only ever an unfinished export that nobody was given; its directories may be read-only
  const open=d=>{chmodSync(d,0o700);for(const e of readdirSync(d,{withFileTypes:true})) if(e.isDirectory()) open(join(d,e.name))}
  open(directory(cwd));rmSync(cwd,{recursive:true})
}
// The export gets its real name only when it is complete. resume:true takes up
// what an interrupted preparation of the same plan left behind.
export function prepareReview({repo,parent,leaf,base,resume=false}) {
  directory(repo);privateDir(parent)
  ok(hash(base) && /^[a-zA-Z0-9_-]{1,80}$/.test(leaf) &&
    word(repo,'rev-parse','--verify',base+'^{commit}')===base,'unavailable review commit')
  const cwd=join(parent,leaf), draft=join(parent,partial(leaf)), files=new Map()
  ok(resume || !st(cwd),'review path already occupied') // never reuse another reviewer's view
  const records=git(repo,['ls-tree','-rz','--full-tree',base])
  const decoded=new TextDecoder('utf-8',{fatal:true}).decode(records)
  let total=0
  for (const entry of decoded.split('\0').filter(Boolean)) {
    const m=/^(100644|100755) blob ([0-9a-f]{40,64})\t([\s\S]+)$/.exec(entry)
    ok(m && hash(m[2]) && m[3].split('/').every(x=>x && !['.','..','.git'].includes(x.toLowerCase())),
      'unsupported review tree (links, gitlinks and special paths refused)')
    const blob=git(repo,['cat-file','blob',m[2]])
    total+=blob.length;ok(total<=64*1024*1024,'review export exceeds limit')
    files.set(m[3],blob)
  }
  const plan=()=>Object.freeze({role:'review',repo,cwd,branch:null,base,meta:null,identity:folderId(cwd)})
  const left=st(cwd) && compare(directory(cwd),files)
  ok(left!=='other','review path holds something else')
  if(left==='whole') return plan()
  if(left==='part') discard(cwd)
  if(st(draft)) discard(draft)
  mkdirSync(draft,{mode:0o700})
  const dirs=new Set([draft])
  for(const [name,blob] of files) {
    const file=join(draft,name)
    for (let p=dirname(file);p!==draft;p=dirname(p)) dirs.add(p)
    mkdirSync(dirname(file),{recursive:true,mode:0o700})
    writeFileSync(file,blob,{flag:'wx',mode:0o400})
  }
  ok(compare(draft,files)==='whole','review export differs from the commit')
  for (const p of [...dirs].sort((a,b)=>b.length-a.length)) chmodSync(p,0o500)
  renameSync(draft,cwd)
  return plan()
}
// A finished review needs its copy no more. The record of the dispatch says what this folder
// is. What the reviewer put into it does not, and goes to the recycle area with it.
export function folderId(path) {
  const s=lstatSync(directory(path),{bigint:true})
  return [s.ino,s.birthtimeNs].join(':')
}
export function stableId(id) {
  return typeof id==='string' && /^(?:\d+:)?\d+:-?\d+$/.test(id) ? id.split(':').slice(-2).join(':') : null
}
export function sameId(a,b) {const id=stableId(a);return id!==null && id===stableId(b)}
export function removeReview(tree,recycle,source={}) {
  ok(tree.role==='review','not a review export')
  ok(tree.identity && (sameId(folderId(tree.cwd),tree.identity) ||
    (recycle.released(tree,source.ref) && st(join(tree.cwd,'.git'))?.isDirectory() &&
      word(tree.cwd,'rev-parse','--show-toplevel')===tree.cwd)),
    'review folder identity is unknown or changed')
  return recycle.take(tree,source)
}
// `after`: the earlier dispatch of the same line that this one takes the checkout over from.
export function claimWriter(tree,key,after=null) {
  const {cwd}=tree
  ok(tree.role==='dev' && lstatSync(join(directory(cwd),'.git')).isFile(),'linked writer checkout required')
  const admin=directory(word(cwd,'rev-parse','--absolute-git-dir'))
  ok(word(cwd,'symbolic-ref','--short','HEAD')===tree.branch,'writer branch changed')
  // Durable per-worktree, not per process, recipient, spool or branch-name cache.
  const file=join(admin,'murcott-n7-writer')
  try {return writeFileSync(file,key+'\n',{flag:'wx',mode:0o600,flush:true})}
  catch(e) {
    const now=e.code==='EEXIST' && readFileSync(file,'utf8')
    if(now===key+'\n') return
    if(!now || after===null || now!==after+'\n') throw e
  }
  const next=file+'.next'
  writeFileSync(next,key+'\n',{mode:0o600,flush:true});renameSync(next,file)
}
export const digest = b => createHash('sha256').update(b).digest('hex')
// Only the checkouts of developers take a place. `roles` is the host's record: path -> role
// of the dispatch it was made for. A folder without a record counts when it is a checkout.
export const writers=(parent,roles=new Map())=>readdirSync(privateDir(parent),{withFileTypes:true}).filter(e=>{
  const path=join(parent,e.name)
  return e.isDirectory() && (roles.has(path) ? roles.get(path)==='dev' : st(join(path,'.git')))
}).map(e=>e.name)
// `own`: the place this dispatch may already hold from an interrupted preparation.
export function assertCapacity(parent,max,roles,own=null) {
  const used=writers(parent,roles).filter(n=>n!==own).length
  if(used>=max) throw refusal(409,'worktree_limit','worktree limit reached: '+used+' of '+max+' in '+parent+
    '. Release a checkout you no longer need, or raise worktrees.max',{used,max})
}
