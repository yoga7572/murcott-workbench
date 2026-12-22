import { git } from '../dispatch/workspace.mjs'

export const LIMITS={files:300,lines:6000,width:2000}
const FLAGS=['--no-color','--no-ext-diff','--no-textconv','--no-renames','--full-index']
const text=b=>b.toString('utf8')
const sha=s=>/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(s)

export function isCommit(repo,c) {
  try {return sha(c) && text(git(repo,['rev-parse','--verify','--quiet',c+'^{commit}'])).trim()===c} catch {return false}
}
export function mergeBase(repo,a,b) {
  try {return text(git(repo,['merge-base',a,b])).trim()||null} catch {return null}
}
// -z keeps every path literal, including quotes, newlines and non-ASCII names.
function entries(repo,base,cand) {
  const raw=text(git(repo,['diff',...FLAGS,'--raw','--numstat','-z',base,cand,'--'])).split('\0')
  const files=[], counts=new Map()
  for(let i=0;i<raw.length;i++) {
    if(raw[i].startsWith(':')) files.push({status:raw[i].split(' ').at(-1)[0],path:raw[++i]})
    else {
      const m=/^(-|\d+)\t(-|\d+)\t([\s\S]+)$/.exec(raw[i])
      if(m) counts.set(m[3],m[1]==='-' ? null : [Number(m[1]),Number(m[2])])
    }
  }
  return files.map(f=>{
    const n=counts.get(f.path)??null
    return {path:f.path,status:f.status,adds:n?.[0]??null,dels:n?.[1]??null,binary:n===null,hunks:[]}
  })
}
export function stats(repo,base,cand) {
  const files=entries(repo,base,cand), sum=k=>files.reduce((n,f)=>n+(f[k]??0),0)
  return {files:files.length,adds:sum('adds'),dels:sum('dels')}
}
// One patch per file, in the order of `git diff --raw`, so a path never has to be
// parsed back out of a patch header.
function hunksOf(repo,base,cand,path,budget) {
  const rows=text(git(repo,['--literal-pathspecs','diff',...FLAGS,'-U3',base,cand,'--',path])).split('\n')
  const hunks=[]; let hunk=null,left=[0,0],o=0,n=0
  for(const row of rows) {
    if(left[0]<=0 && left[1]<=0) {
      const m=/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(row)
      if(!m) continue
      if(budget.lines<=0) return {hunks,cut:true}
      o=Number(m[1]);n=Number(m[3]);left=[Number(m[2]??1),Number(m[4]??1)]
      hunk={header:row,lines:[]};hunks.push(hunk);continue
    }
    const k=row[0]
    if(k==='\\') continue // "No newline at end of file"
    if(budget.lines--<=0) return {hunks,cut:true}
    const t=row.slice(1), line={k,o:k==='+'?null:o++,n:k==='-'?null:n++,t:t.slice(0,LIMITS.width)}
    if(t.length>LIMITS.width) budget.cut=true
    if(k!=='+') left[0]--
    if(k!=='-') left[1]--
    hunk.lines.push(line)
  }
  return {hunks,cut:false}
}
export function diff(repo,base,cand) {
  const all=entries(repo,base,cand), files=all.slice(0,LIMITS.files), budget={lines:LIMITS.lines,cut:false}
  let truncated=all.length>files.length
  for(const f of files) {
    if(f.binary) continue
    if(budget.lines<=0) {truncated=true;continue}
    let r
    try {r=hunksOf(repo,base,cand,f.path,budget)}
    catch(e) {if(e.code!=='ENOBUFS') throw e; r={hunks:[],cut:true}}
    f.hunks=r.hunks; truncated||=r.cut
  }
  return {base,cand,truncated:truncated||budget.cut,files}
}
