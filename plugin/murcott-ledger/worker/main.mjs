// Orca glue only. What it knows about Murcott is in ./murcott.mjs.
import { SAMPLE,fromFile,reviewFile } from './murcott.mjs'
import { reviewNotes } from './review-notes.mjs'
import { attach,signIn } from './launch.mjs'

let stopWatch=()=>{}, stopNotes=()=>{}
export default async function activate(orca,{attachHost=attach,signInHost=signIn,reviewOptions={}}={}) {
  let host=null, joining=null
  const keep={get:()=>orca.secrets.get('login'),set:v=>orca.secrets.set('login',v)}
  const use=h=>{host=h;stopWatch();stopWatch=h.watch(changed,()=>{if(host===h) host=null;orca.log('host stream ended')});return h}
  // One attempt at a time: the panel, a command and the start of the worker may all ask at once.
  const join=()=>host ?? (joining??=(async()=>{
    const root=await orca.settings.get('root');return root ? use(await attachHost(root,keep)) : null})().finally(()=>{joining=null}))
  const read=async()=>{
    const source=await orca.settings.get('source')
    const v=source==='host' ? (await join() ? await host.read() : {source,writable:false,tasks:[],needsLogin:true})
      : source==='sqlite' ? await fromFile(await orca.settings.get('ledger')) : SAMPLE
    await bar(v);return v
  }
  async function bar(v) {
    const last=v.tasks.flatMap(t=>t.rounds.slice(-1)), bad=last.filter(r=>r.check?.state==='failed' && !r.verdict).length
    const wait=last.filter(r=>r.said && !r.verdict).length
    await orca.host.call('statusBar.update',{id:'checks',text:bad ? `主機檢查 ${bad} 失敗` : wait ? `${wait} 待裁決` : 'Murcott',tone:bad ? 'danger' : wait ? 'warning' : 'neutral'}).catch(()=>{})
  }
  const changed=async()=>{try {await read()} catch {} orca.panels.post('ledger.changed',{})}
  const need=async()=>{if(!await join()) throw Object.assign(Error('尚未連上 Murcott 主機'),{code:'unavailable'});return host}
  orca.panels.handle('ledger.read',read)
  orca.panels.handle('ledger.source',async({source,ledger,root})=>{
    await orca.settings.set('source',source)
    for(const [k,v] of Object.entries({ledger,root})) if(v!==undefined) await orca.settings.set(k,v)
    return read()
  })
  orca.panels.handle('host.connect',async({url})=>{ // the whole sign-in address, its code works once
    use(await signInHost(url,keep))
    await orca.settings.set('source','host');return read()
  })
  orca.panels.handle('ledger.start',async({text,seat='claude'})=>{await (await need()).start(text,seat);return read()})
  orca.panels.handle('ledger.sendBack',async({task,cand,...rest})=>{await (await need()).sendBack(task,cand,rest);return read()})
  orca.panels.handle('ledger.accept',async({task,cand,text})=>{await (await need()).judge(task,cand,'PASS',text);return read()})
  orca.panels.handle('ledger.aside',async({task,text})=>{await (await need()).aside(task,text);return read()})
  orca.panels.handle('ledger.diff',async({task,cand})=>(await need()).diff(task,cand))
  // The review page is an editor for a file type, so there must be a file that names the candidate. The person
  // opens it: opening it from here needs workspace:write, which also grants much that Murcott has no use for.
  orca.panels.handle('ledger.review',async({task,cand})=>({path:reviewFile((await need()).repo,{task,cand})}))
  // Only a native delivered review event may create evidence. Other data sources
  // remain read-only, and no event starts a host or signs in implicitly.
  const notes=reviewNotes({need:async()=>{
    if(await orca.settings.get('source')!=='host' || !host)throw Error('review notes: no matching signed-in host')
    return host
  },workspaceList:()=>orca.host.call('workspace.list',{}),log:m=>orca.log(m),...reviewOptions})
  if(orca.events?.on) {
    const sub=orca.events.on('review.notes.sent',async event=>{
      try {await notes(event);await changed()} catch(e) {orca.log(e.message);throw e}
    })
    stopNotes=()=>sub.dispose()
  }
  orca.commands.register('refresh',changed)
  await read().catch(e=>orca.log('read: '+e.message))
}
export function deactivate() {stopNotes();stopNotes=()=>{};stopWatch()}
