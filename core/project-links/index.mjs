import {basename,sep} from 'node:path';
import {randomUUID} from 'node:crypto';
import {anchor,relative,read,listMd,replace,receive,hash,linkTree,observe} from './files.mjs';
import {parse,rows,refs,ident,replacement,changeset} from './markdown.mjs';

function need(ok,why='invalid project-links input') { if (!ok) throw Error(why); }
function md(p,prefix) { relative(p); need(p.startsWith(prefix+'/') && p.endsWith('.md')); return p; }
function obj(v,keys) {
  need(v!==null && typeof v==='object' && !Array.isArray(v));
  need(Object.keys(v).sort().join('\0')===keys.split(' ').sort().join('\0'));
}
// Known credential-like sources are quarantined, never included in hits or errors.
// This is a backstop. Seat-visible facts are release-pinned by a trusted curator.
function clean(s) {
  need(typeof s==='string' && !/(?:-----BEGIN [^\n]*PRIVATE KEY-----|\bBearer\s+\S+|\b(?:sk-[\w-]{10,}|gh[pousr]_[\w]{10,}|AKIA[A-Z0-9]{16})|\beyJ[\w-]+\.[\w-]+\.[\w-]+|(?:api[_ -]?key|access[_ -]?token|secret|password|passwd|cookie|authorization|密[钥鑰碼码]|令牌)["']?\s*[:=]\s*\S|https?:\/\/[^/\s]+:[^/\s]+@)/i.test(s),'source withheld');
  return s;
}
function item(s) {
  need(typeof s==='string' && !!s.trim() && s.length<=1024 && !/[|\x00-\x1f\x7f]/.test(s));
  return clean(s);
}
function digest(s) { need(typeof s==='string' && /^[a-f0-9]{64}$/.test(s));return s; }
const ptr = (p,t,id)=>'ledger:'+encodeURIComponent(p)+'/'+t+'/'+id;
const below=(a,b)=>a===b || b.startsWith(a.endsWith(sep)?a:a+sep);
export function openLinks({projectRoot,wikiRoot,worktreeRoot,owner,seats=[],factPins=[],ledger}) {
  need(ident(owner) && Array.isArray(seats) && seats.every(ident) && !seats.includes(owner));
  const members=new Set([owner,...seats]);
  const auth=a=>need(members.has(a),'explicit bound viewer required');
  const own=a=>{auth(a);need(a===owner,'owner only');};
  const root=anchor(projectRoot), wiki=wikiRoot==null?null:anchor(wikiRoot);
  const tree=worktreeRoot==null?null:anchor(worktreeRoot), project=basename(root.path);
  need(project && !/[\x00-\x1f\x7f]/.test(project));
  const dirs=[root,wiki,tree].filter(Boolean);
  for(const a of dirs) for(const b of dirs) if(a!==b) need(!below(a.path,b.path),'overlapping roots');
  need(ledger && typeof ledger.current==='function' && typeof ledger.original==='function');
  // Copy service-owned inputs; a caller cannot mutate scope by retaining an array.
  const pins=factPins.map(p=>{
    obj(p,'file line sha256');
    if(p.file!=='環境事實.md') md(p.file,'environment');
    need(Number.isSafeInteger(p.line)&&p.line>0);
    return {file:p.file,line:p.line,sha256:digest(p.sha256)};
  });
  let wikiScope=[], pending=new Map();
  function source(file) {const f=read(root,file);clean(f.text);return f;}
  function scan(a) {
    auth(a);
    const files=['README.md',...listMd(root,'prd'),...listMd(root,'changes')];
    return {version:1,project,documents:files.map(f=>{
      const s=source(f);return {...parse(f,s.text),sha256:s.hash};
    })};
  }
  function decision(a,task) {
    auth(a);need(ident(task));
    const d=ledger.current(project,task,a);
    if (d==null) return null;
    need(d.project===project && d.task===task && ident(d.id) && d.actor===owner &&
      ['rule','judge'].includes(d.kind) && typeof d.text==='string','invalid or unavailable ledger decision');
    clean(d.text); return {id:d.id,text:d.text,kind:d.kind};
  }
  function propose(a,cmd) {
    own(a);obj(cmd,'change task event STATE NEXT FAILED');
    const file=md(cmd.change,'changes'), task=cmd.task, d=decision(a,task);
    need(d && d.id===cmd.event,'not the current owner decision');
    const base=source(file), doc=parse(file,base.text);
    const values={evidence:ptr(project,task,d.id)};
    for (const k of ['STATE','NEXT','FAILED']) values[k]=item(cmd[k]);
    const update=changeset(file,base.text,replacement(doc,task,values)), id=randomUUID();
    const review={version:1,id,project,task,event:d.id,file,baseSha256:base.hash,
      diff:update.diff,diffSha256:hash(update.diff),afterSha256:hash(update.text)};
    pending.set(id,{review:{...review},base,next:update.text,decisionHash:hash(d.text)});
    return review;
  }
  function confirm(a,cmd) {
    own(a);obj(cmd,'id diffSha256 approve');need(cmd.approve===true);
    const v=pending.get(cmd.id);need(v && digest(cmd.diffSha256)===v.review.diffSha256,'unknown or unreviewed proposal');
    const d=decision(a,v.review.task);
    need(d && d.id===v.review.event && hash(d.text)===v.decisionHash,'decision changed');
    replace(root,v.review.file,v.base,v.next);
    pending.delete(cmd.id);return {version:1,file:v.review.file,sha256:v.review.afterSha256};
  }
  function consistency(a,task,file) {
    auth(a);md(file,'changes');
    const d=decision(a,task); if(!d) return {status:'not-compared',file};
    const actual=parse(file,source(file).text).decisions.filter(x=>x.source===ptr(project,task,d.id))
      .map(x=>({...x,sha256:hash(x.text)})), expected={...d,sha256:hash(d.text)};
    const reason=!actual.length?'missing':actual.length>1?'ambiguous':actual[0].sha256!==expected.sha256?'changed':null;
    return {status:reason?'正本未同步':'synced',reason,file,expected,actual};
  }
  function taskDraft(a,input) {
    auth(a);
    if (input?.origin==='room') {
      obj(input,'origin task requirements');need(ident(input.task) && typeof input.requirements==='string');
      const {r,ac}=refs(input.requirements);
      return {project,task:input.task,origin:'room',r,ac,mapping:r.length||ac.length?'mapped':'未对应需求'};
    }
    obj(input,'origin task file');need(input.origin==='change' && ident(input.task));
    const file=md(input.file,'changes'), s=source(file);
    const t=parse(file,s.text).tasks.filter(x=>x.task===input.task);need(t.length===1,'ambiguous or missing task');
    return {project,origin:'change',...t[0],sha256:s.hash};
  }
  function facts(a,query) {
    auth(a);need(typeof query==='string' && !!query.trim());
    const out=[];
    for (const p of pins) {
      const all=rows(read(root,p.file).text), i=p.line-1;
      if (!all[i]?.trim() || (i>0 && all[i-1].trim())) continue;
      let end=i+1;while(end<all.length && all[end].trim()) end++;
      const text=all.slice(i,end).join('\n');
      if(hash(text)!==p.sha256) continue;
      try{clean(text);}catch{continue;}
      if(text.toLowerCase().includes(query.toLowerCase())) out.push({...p,endLine:end,text});
    }
    return out;
  }
  function selectWiki(a,files) {
    own(a);need(wiki && Array.isArray(files));const selected=new Set();
    for (const f of files) {
      if(f!=='index.md') md(f,'wiki');
      clean(read(wiki,f).text);selected.add(f);
    }
    wikiScope=[...selected].sort();return [...wikiScope];
  }
  function wikiSearch(a,query) {
    auth(a);need(typeof query==='string');const hits=[];
    for (const file of wikiScope) {
      const s=read(wiki,file); const lines=rows(clean(s.text));
      lines.forEach((text,i)=>{if(text && text.toLowerCase().includes(query.toLowerCase()))
        hits.push({file,line:i+1,text,sha256:s.hash});});
    }
    return hits;
  }
  function collect(a,cmd) {
    own(a);obj(cmd,'task event approve');need(wiki && cmd.approve===true && ident(cmd.task) && ident(cmd.event));
    const o=ledger.original(project,cmd.task,cmd.event,a);
    need(o?.project===project && o.task===cmd.task && o.id===cmd.event && typeof o.text==='string','original unavailable');
    clean(o.text);
    const source=ptr(project,cmd.task,cmd.event), sha256=hash(o.text);
    const file=receive(wiki,'Source: '+source+'\nSHA-256: '+sha256+'\n\n'+o.text);
    return {version:1,file,source,sha256};
  }
  function watch(a,notify,period=500) {
    auth(a);need(typeof notify==='function' && Number.isSafeInteger(period) && period>=20 && period<=60000);
    let previous;
    function tick(){
      let value;
      try {value={ok:true,snapshot:scan(a)};} catch {value={ok:false,error:'project unavailable'};}
      const key=hash(JSON.stringify(value));
      if(key!==previous){previous=key;notify(value);}
    }
    const stop=observe(root,tick,period);
    try{tick();}catch(e){stop();throw e;}return stop;
  }
  return Object.freeze({scan,watch,taskDraft,consistency,propose,confirm,
    pending(a){own(a);return [...pending.values()].map(v=>({...v.review}));},
    discard(a,id){own(a);return pending.delete(id);},facts,selectWiki,wikiSearch,collect,
    attachWorktree(a){own(a);need(tree);return linkTree(tree,root);}});
}
