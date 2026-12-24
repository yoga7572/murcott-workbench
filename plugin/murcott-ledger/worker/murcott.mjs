// Murcott client without a word of Orca: static sample, ledger file (read-only), host.
// Every source answers the same shape: {source, writable, tasks:[{id,title,stage,rounds,judgments}]}
import http from 'node:http'
import { mkdirSync,writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'

const place=text=>{const m=/\nat (\S+?)(?::([1-9][0-9]*))?$/.exec(text);return m ? {text:text.slice(0,m.index),path:m[1],line:m[2]?Number(m[2]):null} : {text,path:null,line:null}}
const outcome=c=>c.reason ? 'skipped' : c.results.every(r=>r.exit===0 && !r.timeout) ? 'passed' : 'failed'

export const SAMPLE={source:'sample',writable:false,tasks:[{id:'T1',title:'略過空值，擋掉文字',stage:'deciding',
  rounds:[{cand:'3f9ac1d',gen:1,seat:'claude',said:{work:'DONE',text:'全部測試通過，可以驗收'},verdict:null,judged:null,open:[],can:[],
    check:{state:'failed',at:null,reason:null,results:[{command:'node --test',exit:1,ms:212,timeout:false,tail:'✖ refuses text\n  Missing expected exception (TypeError).'},
      {command:'test -z "$(grep -n TODO sum.mjs)"',exit:0,ms:9,timeout:false,tail:''}]}}],
  judgments:[{id:'J0',cand:'91c22b0',verdict:'FAIL',text:'空值沒有略過',unsigned:true,at:null}],counters:[]}]}

// The ledger file, opened read-only. No host needed; nothing can be written this way.
export async function fromFile(path) {
  const {DatabaseSync}=await import('node:sqlite'), db=new DatabaseSync(path,{readOnly:true}), tasks=new Map()
  try {
    const format=db.prepare('PRAGMA user_version').get().user_version
    if(format!==4) throw Error('unsupported ledger format '+format)
    for(const {actor,body} of db.prepare('SELECT actor,body FROM events ORDER BY seq').all()) {
      const c=JSON.parse(body)
      if(!tasks.has(c.task)) tasks.set(c.task,{id:c.task,title:'',stage:null,rounds:[],judgments:[],counters:[]})
      const t=tasks.get(c.task), j=t.rounds.find(r=>r.job===c.job)
      if(c.kind==='rule' && !t.title) t.title=c.text.split('\n')[0]
      if(c.kind==='candidate') t.rounds.push({job:c.job,cand:c.cand,gen:c.gen,seat:actor,said:null,check:null,verdict:null,judged:null,open:[],can:[]})
      if(c.kind==='receipt' && j) j.said={work:c.work,text:c.text}
      if(c.kind==='check' && j) j.check={state:outcome(c),at:null,reason:c.reason??null,results:c.results??[]}
      if(c.kind==='counter') t.counters.push({id:c.id,cand:c.cand,open:true,...place(c.text)})
      if(c.kind==='judge') {t.judgments.push({id:c.id,cand:c.cand,verdict:c.verdict,text:c.text,unsigned:!c.sig,at:null});if(j) j.verdict=c.verdict}
    }
  } finally {db.close()}
  return {source:'sqlite',writable:false,tasks:[...tasks.values()]}
}

// Writes the file the review page opens and returns its place inside the repository.
export function reviewFile(repo,{task,cand}) {
  const dir='.murcott-review';mkdirSync(join(repo,dir),{recursive:true,mode:0o700})
  writeFileSync(join(repo,dir,'.gitignore'),'*\n')
  const path=dir+'/'+cand.slice(0,7)+'.murcott-review';writeFileSync(join(repo,path),JSON.stringify({task,cand}));return path
}

// The running host, over the same /ui routes as Murcott's own page.
export function connect(origin,{cookie=null,fetchAgent,request=http.request,stream=http.get}={}) {
  origin=new URL(origin).origin
  if(new URL(origin).hostname!=='127.0.0.1') throw Error('only a host on this machine')
  const call=(method,path,body)=>new Promise((yes,no)=>{
    const req=request(origin+path,{method,agent:fetchAgent??false,headers:{...(cookie ? {Cookie:cookie} : {}),
      ...(method==='POST' ? {Origin:origin,'Content-Type':'application/json'} : {})}},res=>{
      const chunks=[];res.on('data',c=>chunks.push(c));res.on('error',no)
      res.on('end',()=>{let v=null;try {v=JSON.parse(Buffer.concat(chunks))} catch {}
        if(res.statusCode!==200) return no(Object.assign(Error(v?.error ?? 'HTTP '+res.statusCode),{status:res.statusCode,code:v?.code}))
        const set=res.headers['set-cookie']?.[0];if(set) cookie=set.split(';')[0]
        yes(v)})})
    req.on('error',no);req.end(body===undefined ? undefined : JSON.stringify(body))
  })
  const task=async(id,stage=null)=>{
    const {task:t={},cards}=await call('GET','/ui/tasks/'+encodeURIComponent(id))
    const last=new Map(cards.filter(c=>c.type==='check').map(c=>[c.cand,c]))
    return {id,title:t.title??id,stage,
      rounds:cards.filter(c=>c.type==='candidate').map(c=>{const k=last.get(c.cand);return {cand:c.cand,gen:c.gen,seat:c.seat,said:c.receipt,verdict:c.verdict,judged:c.judged,
        open:c.counters,can:c.actions,check:{state:c.checks.state,at:k?.at??null,reason:k?.reason??null,results:k?.results??[]}}}),
      judgments:cards.filter(c=>c.type==='judge').map(({id,cand,verdict,text,unsigned,at})=>({id,cand,verdict,text,unsigned,at})),
      counters:cards.filter(c=>c.type==='counter').map(({id,cand,text,path,line,open})=>({id,cand,text,path,line,open})),
      asides:cards.filter(c=>c.type==='message' && c.mode==='aside').map(({id,text,at,delivery})=>({id,text,at,delivery}))}
  }
  return {
    get cookie() {return cookie},
    login:code=>call('POST','/ui/login',{code}),
    async read() {const s=await call('GET','/ui/state');return {source:'host',writable:true,tasks:await Promise.all(s.tasks.map(t=>task(t.id,t.stage)))}},
    get:path=>call('GET',path),post:(path,body)=>call('POST',path,body),
    diff:(id,cand)=>call('GET','/ui/tasks/'+encodeURIComponent(id)+'/diff?cand='+cand),
    start:(text,seat)=>call('POST','/ui/start',{id:randomUUID(),text,seat}),
    // Return with a counterexample: two ledger events, the counter first, then the verdict that saw it.
    async sendBack(id,cand,{text,path,line,why,redo}) {
      const n=randomUUID();await call('POST','/ui/tasks/'+id+'/counter',{id:n,cand,text,...(path ? {path,...(line ? {line} : {})} : {})})
      const r=await judge(id,cand,'FAIL',why||text)
      // The next round: the host makes a new packet, which carries the open counterexample.
      return redo ? call('POST','/ui/tasks/'+id+'/dispatch',{id:randomUUID(),seat:redo,role:'dev',start:true,text}) : r
    },
    judge:(...a)=>judge(...a),
    aside:(id,text)=>call('POST','/ui/tasks/'+id+'/say',{id:randomUUID(),text,to:null,mode:'aside'}),
    watch(changed,ended) { // SSE: {"rev":N}; the caller reads again
      const req=stream(origin+'/ui/events',{agent:false,headers:{Cookie:cookie}},res=>{res.on('data',d=>{if(String(d).includes('data:')) changed()});res.on('end',ended);res.on('error',ended)})
      req.on('error',ended);return ()=>req.destroy()
    }
  }
  async function judge(id,cand,verdict,text) {
    const now=await task(id), r=now.rounds.findLast(r=>r.cand===cand)
    const open=now.counters.filter(c=>c.cand===cand && c.open).map(c=>c.id)
    return call('POST','/ui/tasks/'+id+'/judge',{id:randomUUID(),cand,verdict,text,seen:open,judged:r.judged})
  }
}
