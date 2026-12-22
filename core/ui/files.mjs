import { readFileSync,readdirSync,realpathSync,statSync } from 'node:fs'
import { extname,join,sep } from 'node:path'
import { anchor,listMd,read } from '../project-links/files.mjs'
import { mask as cover,M } from '../../sources/common.mjs'
import { git } from '../dispatch/workspace.mjs'

export const redact=s=>cover(s).replaceAll(M,'[redacted]')
const TYPES={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.mjs':'text/javascript; charset=utf-8',
  '.css':'text/css; charset=utf-8','.json':'application/json; charset=utf-8','.svg':'image/svg+xml','.png':'image/png',
  '.ico':'image/x-icon','.woff2':'font/woff2','.webmanifest':'application/manifest+json'}
// Seat text is untrusted and this page can act as the owner, so no inline script.
export const PAGE_HEADERS={'Content-Security-Policy':"default-src 'self'; style-src 'self' 'unsafe-inline'; "+
  "img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  'Referrer-Policy':'no-referrer','X-Content-Type-Options':'nosniff','Cache-Control':'no-cache'}

export function staticFile(root,pathname) {
  let parts
  try {parts=decodeURIComponent(pathname).split('/').slice(1)} catch {return null}
  if(parts.at(-1)==='') parts[parts.length-1]='index.html'
  if(parts.some(s=>!s || s.startsWith('.') || /[\\\0]/.test(s))) return null
  try {
    const base=realpathSync(root), file=realpathSync(join(base,...parts)), type=TYPES[extname(file)]
    // Resolved after links: a link inside web/ cannot lead outside it.
    if(!file.startsWith(base+sep) || !type || !statSync(file).isFile()) return null
    return {type,body:readFileSync(file)}
  } catch {return null}
}

const visible=e=>!e.name.startsWith('.')
export function docFiles(meta) {
  const root=anchor(meta), top=readdirSync(root.path,{withFileTypes:true}).filter(visible)
  const files=top.filter(e=>e.isFile() && e.name.endsWith('.md')).map(e=>e.name).sort()
  const dirs=top.filter(e=>e.isDirectory()).map(e=>e.name).sort()
  return ['README.md',...files.filter(f=>f!=='README.md')].filter(f=>files.includes(f))
    .concat(dirs.flatMap(d=>listMd(root,d)))
}
export const docText=(meta,path)=>redact(read(anchor(meta),path).text)

const clip=s=>redact(s).trim().slice(0,300)
export function searchDocs(meta,q) {
  const needle=q.toLowerCase(), hits=[]
  for(const file of docFiles(meta)) {
    let text
    try {text=docText(meta,file)} catch {continue}
    text.split('\n').forEach((line,i)=>{if(line.toLowerCase().includes(needle))
      hits.push({source:'doc',task:null,ref:file+':'+(i+1),at:null,text:clip(line)})})
  }
  return hits
}
export function searchCode(repo,commit,q) {
  let out
  try {out=git(repo,['grep','-I','-n','-z','-i','-F','-e',q,commit,'--']).toString('utf8')}
  catch(e) {if(e.status===1) return [];throw e}
  return out.split('\n').filter(Boolean).map(row=>{
    const [path,line,...text]=row.split('\0')
    return {source:'code',task:null,ref:path.slice(commit.length+1)+':'+line,at:null,text:clip(text.join(''))}
  })
}
