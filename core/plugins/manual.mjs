import { mkdirSync,readFileSync,writeFileSync,realpathSync,lstatSync,openSync,closeSync,opendirSync } from 'node:fs'
import { resolve,join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { id,keys,dict,need,digest,owner,PRODUCT } from './protocol.mjs'

const sha=s=>typeof s==='string'&&/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(s)
const rel=s=>typeof s==='string'&&s.length<240&&s.split('/').every(x=>/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,79}$/.test(x))
function safeRead(path,limit) {
  need(realpathSync(path)===resolve(path),'LINK_REJECTED');const st=lstatSync(path)
  need(st.isFile()&&st.nlink===1&&st.size<=limit,'UNSAFE_FILE')
  return new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(readFileSync(path))
}
function textFile(dir,relpath,value) {
  need(rel(relpath));const dest=join(dir,relpath),parent=resolve(dest,'..')
  mkdirSync(parent,{recursive:true,mode:0o700});need(realpathSync(parent)===parent)
  writeFileSync(dest,value,{flag:'wx',mode:0o600})
}
// Read the repository configuration ourselves BEFORE starting Git. Narrow
// profile: a standalone git-init checkout, not a general repository validator.
function plainConfig(path) {
  const input=safeRead(path,8192)
  need(/^[\t\r\n\x20-\x7e]*$/.test(input)&&!input.includes('\\'),'UNSAFE_GIT_CONFIG')
  const values=new Map()
  let section=''
  for(const line of input.split('\n').map(x=>x.trim())){
    if(!line||/^[#;]/.test(line))continue
    const header=/^\[(core|extensions)\]$/i.exec(line)
    if(header){section=header[1].toLowerCase();continue}
    const entry=/^([a-z]+)\s*=\s*([a-z0-9]+)$/i.exec(line)
    need(entry,'UNSAFE_GIT_CONFIG')
    const k=section+'.'+entry[1].toLowerCase(),v=entry[2].toLowerCase()
    const bool=/^core\.(filemode|logallrefupdates|ignorecase|precomposeunicode|symlinks|protecthfs|protectntfs)$/
    need(!values.has(k)&&(
      k==='core.repositoryformatversion'&&/^[01]$/.test(v)||
      k==='core.bare'&&v==='false'||
      bool.test(k)&&/^(true|false)$/.test(v)||
      k==='extensions.objectformat'&&v==='sha256'),'UNSAFE_GIT_CONFIG')
    values.set(k,v)
  }
  need(values.get('core.bare')==='false'&&values.get('core.repositoryformatversion')===
    (values.has('extensions.objectformat')?'1':'0'),'UNSAFE_GIT_CONFIG')
}
function absent(path) {
  try{lstatSync(path);return false}catch(e){if(e.code==='ENOENT')return true;throw e}
}
function privateCheckout(tree,root,xdg) {
  const dot=join(tree,'.git')
  need(realpathSync(tree)===tree&&lstatSync(tree).isDirectory()&&
    lstatSync(dot).isDirectory()&&realpathSync(dot)===dot,'NOT_PRIVATE_CHECKOUT')
  need(absent(xdg)&&absent(join(root,'.gitconfig')),'UNSAFE_GIT_CONFIG')
  const uid=process.getuid()
  let limit=50000
  // Inspect ignored and hidden entries too. A linked file or directory may
  // point outside the tree even when Git status considers it clean.
  function walk(path,area='',depth=0) {
    const st=lstatSync(path)
    need(--limit>=0&&depth<=48&&st.uid===uid&&(st.mode&0o022)===0&&
      (st.isDirectory()||st.isFile()&&st.nlink===1),'NOT_PRIVATE_CHECKOUT')
    if(!st.isDirectory())return
    const dir=opendirSync(path)
    try{
      for(let e;(e=dir.readSync())!==null;){
        const name=e.name.toLowerCase(),sub=area?area+'/'+name:name
        if(sub==='.git/hooks')need(e.isDirectory(),'CUSTOM_GIT_HOOK')
        if(area==='.git/hooks')need(/^[a-z0-9][a-z0-9-]*\.sample$/.test(e.name)&&e.isFile(),'CUSTOM_GIT_HOOK')
        if(!sub.startsWith('.git/')){
          need(name!=='.git'||depth===0&&e.name==='.git','NOT_PRIVATE_CHECKOUT')
          need(name!=='.gitmodules','NOT_PRIVATE_CHECKOUT')
          need(name!=='.gitattributes','UNSAFE_GIT_ATTRIBUTES')
        }
        need(sub!=='.git/info/attributes','UNSAFE_GIT_ATTRIBUTES')
        if(sub.startsWith('.git/'))need(!name.endsWith('.lock')&&
          !/^\.git\/(merge_|cherry_pick_head$|revert_head$|rebase-|sequencer$|bisect_)/.test(sub),'GIT_CHECKOUT_BUSY')
        need(!['.git/commondir','.git/gitdir','.git/worktrees','.git/config.worktree',
          '.git/objects/info/alternates','.git/objects/info/http-alternates',
          '.git/info/grafts','.git/info/sparse-checkout','.git/shallow'].includes(sub),'NOT_PRIVATE_CHECKOUT')
        walk(join(path,e.name),sub,depth+1)
      }
    }finally{dir.closeSync()}
  }
  walk(tree)
  plainConfig(join(dot,'config'))
}

// Restricted UTF-8 replacement patch. No Git options, paths to copy from,
// executable bits, archives, symlinks, additions/deletions or shell command.
export function replacements(patch,binding) {
  need(keys(patch,'version','assignment','project','base','edits')&&patch.version===1&&
    patch.assignment===binding.assignment&&patch.project===binding.project&&patch.base===binding.base&&
    Array.isArray(patch.edits)&&patch.edits.length>0&&patch.edits.length<=64,'WRONG_PACKAGE')
  const seen=new Set()
  for(const e of patch.edits){
    need(keys(e,'path','before','after')&&rel(e.path)&&Object.hasOwn(binding.sources,e.path)&&
      typeof e.after==='string'&&Buffer.byteLength(e.after)<=262144&&!e.after.includes('\0')&&
      e.before===digest(binding.sources[e.path])&&!seen.has(e.path.toLowerCase()),'INVALID_EDIT')
    seen.add(e.path.toLowerCase())
  }
  return patch.edits
}
export function manual({identity,project,privateRoot,git,lookup,candidate,check,receipt,ms=8000}) {
  owner(identity,project)
  need(realpathSync(privateRoot)===privateRoot&&lstatSync(privateRoot).isDirectory()&&
    (lstatSync(privateRoot).mode&0o077)===0,'PRIVATE_ROOT')
  need(typeof git==='string'&&git.startsWith('/')&&realpathSync(git)===git,'PIN_GIT')
  const mark=join(privateRoot,'n8-project.json')
  try{writeFileSync(mark,JSON.stringify([project,identity.actor]),{flag:'wx',mode:0o600})}catch(e){if(e.code!=='EEXIST')throw e}
  need(safeRead(mark,1024)===JSON.stringify([project,identity.actor]),'WRONG_PROJECT_ROOT')
  const inbox=join(privateRoot,'inbox'),outRoot=join(privateRoot,'exports'), trees=join(privateRoot,'trees'),claims=join(privateRoot,'claims')
  for(const p of [inbox,outRoot,trees,claims]){
    mkdirSync(p,{recursive:true,mode:0o700});need(realpathSync(p)===p&&lstatSync(p).isDirectory())
  }
  const xdg=join(privateRoot,'.n8-git-xdg')
  const cmd=(cwd,args)=>execFileSync(git,args,
    {cwd,env:{HOME:privateRoot,XDG_CONFIG_HOME:xdg,GIT_CONFIG_NOSYSTEM:'1',GIT_ATTR_NOSYSTEM:'1',GIT_TERMINAL_PROMPT:'0',
      GIT_AUTHOR_NAME:PRODUCT,GIT_COMMITTER_NAME:PRODUCT,GIT_AUTHOR_EMAIL:'local@invalid',GIT_COMMITTER_EMAIL:'local@invalid'},
    timeout:ms,maxBuffer:2<<20,stdio:['ignore','pipe','ignore']}).toString('utf8').trim()
  function binding(i,a) {
    owner(i,project);need(i.actor===identity.actor&&id(a),'OWNER_BINDING_REQUIRED')
    const b=lookup({identity:i,assignment:a});need(b&&b.project===project&&b.assignment===a&&id(b.task)&&
      id(b.seat)&&typeof b.requestedModel==='string'&&/^[A-Za-z0-9][A-Za-z0-9_./:-]{0,95}$/.test(b.requestedModel)&&sha(b.base)&&dict(b.sources)&&dict(b.tests)&&
      [b.spec,b.counterexamples].every(x=>typeof x==='string'&&x.trim())&&
      Array.isArray(b.checks)&&b.checks.length>0&&b.checks.every(id)&&new Set(b.checks).size===b.checks.length,'UNBOUND_ASSIGNMENT')
    for(const files of [b.sources,b.tests])need(Object.keys(files).length>0&&Object.entries(files).every(
      ([k,v])=>rel(k)&&typeof v==='string'&&Buffer.byteLength(v)<=262144),'BAD_BUNDLE')
    need(Buffer.byteLength(JSON.stringify(b))<=2<<20,'BUNDLE_LIMIT')
    return b
  }
  function meta(b){return {version:1,project,task:b.task,assignment:b.assignment,seat:b.seat,
    base:b.base,requestedModel:b.requestedModel,checks:b.checks}}
  function seal(b){return digest(JSON.stringify([meta(b),b.spec,b.counterexamples,
    ...[b.sources,b.tests].map(xs=>Object.keys(xs).sort().map(k=>[k,xs[k]]))]))}
  function packet(i,a) {
    const b=binding(i,a),dir=join(outRoot,a);mkdirSync(dir,{mode:0o700})
    textFile(dir,'manifest.json',JSON.stringify(meta(b))+'\n')
    textFile(dir,'spec.md',b.spec);textFile(dir,'counterexamples.md',b.counterexamples)
    for(const [prefix,files] of [['src',b.sources],['tests',b.tests]])
      for(const [path,s] of Object.entries(files))textFile(dir,prefix+'/'+path,s)
    textFile(dir,'RETURN.md','Return one UTF-8 JSON .patch file: {version:1,project,assignment,base,edits:[{path,before,after}]}. before is lowercase SHA-256 of the exported src file bytes; after is its full replacement text. No model claims, receipt or verdict.\n')
    // Keep the export seal PRIVATE; a returned manifest is not a grant.
    writeFileSync(join(claims,'export-'+a),seal(b),{flag:'wx',mode:0o600})
    return {directory:dir,manifest:meta(b)}
  }
  async function receive(i,a,attachment) {
    let b=binding(i,a);const locked=safeRead(join(claims,'export-'+a),128)
    const current=()=>need(seal(binding(i,a))===locked,'ASSIGNMENT_CHANGED')
    current();need(attachment===join(inbox,a+'.patch'),'WRONG_INBOX')
    const edits=replacements(JSON.parse(safeRead(attachment,2<<20)),b)
    const tree=join(trees,a)
    const inspect=()=>privateCheckout(tree,privateRoot,xdg)
    inspect()
    need(realpathSync(cmd(tree,['rev-parse','--show-toplevel']))===tree&&
      cmd(tree,['rev-parse','HEAD'])===b.base&&cmd(tree,['status','--porcelain','--untracked-files=all'])==='','WRONG_TREE')
    for(const e of edits)need(digest(safeRead(join(tree,e.path),262144))===e.before,'BASE_MISMATCH')
    // One owner-private checkout per assignment. An interrupted import must be
    // reconciled before anything else; never replay a commit, check or receipt.
    const fd=openSync(join(claims,'import-'+a),'wx',0o600);closeSync(fd)
    for(const e of edits)writeFileSync(join(tree,e.path),e.after,{flag:'w',encoding:'utf8',flush:true})
    cmd(tree,['add','--',...edits.map(e=>e.path)])
    cmd(tree,['commit','-m','External '+a+'; requested '+b.requestedModel])
    const head=cmd(tree,['rev-parse','HEAD']);need(sha(head)&&head!==b.base)
    const record={...meta(b),origin:'external-seat',actualModel:'unknown',candidate:head}
    current();await candidate(record)
    if(typeof check!=='function'||typeof receipt!=='function')return {record,receipt:null}
    const evidence=[]
    for(const key of b.checks){
      current();inspect() // bound check must not introduce hooks or filters
      const r=await check({project,task:b.task,assignment:a,seat:b.seat,candidate:head,tree,check:key})
      if(!keys(r,'candidate','check','outcome','evidence')||r.candidate!==head||r.check!==key||
        !['passed','failed'].includes(r.outcome)||!id(r.evidence))return {record,receipt:null}
      evidence.push({...r})
    }
    current();inspect();need(cmd(tree,['rev-parse','HEAD'])===head&&
      cmd(tree,['status','--porcelain','--untracked-files=all'])==='','CHECK_TREE_CHANGED')
    const work=evidence.every(x=>x.outcome==='passed')?'DONE':'BLOCKED'
    await receipt({...record,work,evidence})
    return {record,receipt:{work,evidence}}
  }
  return Object.freeze({export:packet,import:receive,authorize:(i,a)=>{binding(i,a)}})
}

export function manualChannel(host,manual,name='manual') {
  async function select(i,op,assignment){
    manual.authorize(i,assignment)
    const r=await host.call(name,'handoff',op,{assignment,artifact:assignment})
    need(r.artifact===assignment,'HANDOFF_SCOPE')
  }
  return {async export(i,a){await select(i,'export',a);return manual.export(i,a)},
    async import(i,a,attachment){await select(i,'import',a);return manual.import(i,a,attachment)}}
}
