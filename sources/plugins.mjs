import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync, linkSync, unlinkSync, realpathSync, lstatSync } from 'node:fs';
import { join, isAbsolute } from 'node:path';
import { randomUUID } from 'node:crypto';
import { show } from '../core/ledger.mjs';
import { sessionPlugin } from './sessions.mjs';
import { mask,safeFields,keyOK,need,digest,decode,readSource,MAX_BYTES,missing,time } from './common.mjs';

const one=(slot,row)=>new Map([[slot,row]]);
const hex=v=>typeof v==='string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(v);
const stamp=s=>({author:s.author??null,at:time(s.at),version:s.version??null});
function object(repo,type,expr) {
  const r=spawnSync('git',['--no-pager','--no-replace-objects','-C',repo,'cat-file','--batch'],{
    env:{PATH:process.env.PATH,LC_ALL:'C',GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null',
      GIT_TERMINAL_PROMPT:'0',GIT_OPTIONAL_LOCKS:'0',GIT_NO_LAZY_FETCH:'1',GIT_ALLOW_PROTOCOL:''},
    input:expr+'\n',maxBuffer:MAX_BYTES,timeout:15000});
  need(!r.error && r.status===0,'Git object reader unavailable');
  const nl=r.stdout.indexOf(10), head=r.stdout.subarray(0,nl).toString();
  if(head===expr+' missing') missing();
  const m=/^[a-f0-9]+ (\w+) (\d+)$/.exec(head);
  need(nl>=0 && m?.[1]===type && nl+2+Number(m[2])===r.stdout.length,'unexpected Git object');
  return r.stdout.subarray(nl+1,-1);
}
function gitRows(ctx,s,slot) {
  need(hex(s.commit) && ctx.roots.some(r=>r.path===s.repo),'pinned git commit and project root required');
  need(!s.path || (!isAbsolute(s.path) && !/[:\\\x00-\x1f]/.test(s.path) &&
    s.path.split('/').every(p=>p && p!=='.' && p!=='..')),'unsafe Git path');
  const raw=object(s.repo,'commit',s.commit);
  const commit=decode(raw), headers=commit.slice(0,commit.indexOf('\n\n')).split('\n');
  const m=/^author (.*) <[^>\n]*> (-?\d+) [+-]\d{4}$/.exec(headers.find(x=>x.startsWith('author '))??'');
  const meta={author:m?.[1]??null,at:m?time(Number(m[2])*1000):null,version:s.commit};
  const rows=one('commit',{...meta,loc:{repo:s.repo,commit:s.commit},raw,body:commit.slice(commit.indexOf('\n\n')+2)});
  if(s.path && slot!=='commit') {
    const blob=object(s.repo,'blob',s.commit+':'+s.path);
    const body=decode(blob); need(!body.includes('\0'),'binary Git blob is not a line source');
    const list=body.split('\n'), clean=mask(body).split('\n');
    if(list.at(-1)==='') list.pop();
    let offset=0;
    list.forEach((b,i)=>{
      const n=Buffer.byteLength(b); if(!slot || slot==='L'+(i+1)) rows.set('L'+(i+1),{...meta,raw:blob.subarray(offset,offset+n),
        body:b,safe:clean[i],loc:{repo:s.repo,commit:s.commit,path:s.path,line:i+1,offset,length:n}});
      offset+=n+1;
    });
  }
  return rows;
}
function material(ctx,s) {
  need(['meta-harness','wiki','attachment'].includes(s.area),'unknown page/attachment kind');
  const raw=readSource(s.file),meta={...stamp(s),version:s.version??digest(raw)};
  if(s.binary===true) {need(s.area==='attachment','binary attachment required');
    const visibleOctets=raw.toString('latin1'),sensitive=mask(visibleOctets)!==visibleOctets;
    return one('file',{...meta,loc:{file:s.file},raw,body:'',safe:sensitive?'[redacted]':'',
      indexMasked:sensitive,binary:true});}
  return one('file',{...stamp(s),loc:{file:s.file},raw,body:decode(raw)});
}
// Trusted N3 receipt adapter supplies the bounded bytes returned by hc AT
// hand-in. Install before returning the ref; never screen-scrape a later turn.
export function installCapture(cas, captureAtReceipt) {
  need(typeof captureAtReceipt==='function' && isAbsolute(cas),'explicit capture and CAS required');
  mkdirSync(cas,{recursive:true,mode:0o700});
  need(realpathSync(cas)===cas && lstatSync(cas).isDirectory(),'private canonical CAS required');
  const b=captureAtReceipt();
  need(typeof b==='string' || b instanceof Uint8Array,'expected snapshot bytes');
  const raw=Buffer.from(b); need(raw.length<=MAX_BYTES,'snapshot too large'); decode(raw);
  const hash=digest(raw), file=join(cas,hash), tmp=join(cas,'.tmp-'+randomUUID());
  writeFileSync(tmp,raw,{flag:'wx',mode:0o600});
  try { try {linkSync(tmp,file);} catch(e) {if(e.code!=='EEXIST') throw e;}
    need(digest(readSource(file))===hash,'CAS content mismatch');
  } finally {unlinkSync(tmp);}
  return hash;
}
function terminal(ctx,s) {
  need(typeof s.hash==='string' && /^[a-f0-9]{64}$/.test(s.hash) && hex(s.commit),'snapshot hash and commit required');
  need(keyOK(s.author) && Number.isSafeInteger(s.at),'bound snapshot author and receipt time required');
  const raw=readSource(join(s.cas,s.hash));
  if(digest(raw)!==s.hash) {const e=Error('snapshot changed');e.code='SOURCE_CHANGED';throw e;}
  return one('snapshot',{...stamp(s),version:s.commit,loc:{hash:s.hash,commit:s.commit},raw,body:decode(raw)});
}
export const builtins=Object.freeze({
  ledger:{rows(ctx,s) {
    const rows=new Map();
    for(const e of ctx.history(s.task).values()) {
      if(e.redacted || !keyOK(e.command.id)) continue;
      const raw=JSON.stringify({seq:e.seq,actor:e.actor,command:e.command,assignment:e.assignment??null});
      const c=e.command, clean=Object.fromEntries(Object.entries(c).filter(([k])=>k!=='sig'&&k!=='publicKey'));
      const safe=JSON.stringify(safeFields(clean));
      rows.set(c.id,{raw,body:JSON.stringify(clean),safe,indexMasked:safe!==JSON.stringify(clean) || !!c.sig || !!c.publicKey,
        author:e.actor,at:null,version:String(e.seq),loc:{task:s.task,event:c.id,seq:e.seq}});
    }
    return rows;
  }},
  git:{rows:gitRows,read:(ctx,s,slot)=>gitRows(ctx,s,slot).get(slot)},claude:sessionPlugin('claude'),codex:sessionPlugin('codex'),
  terminal:{rows:terminal},markdown:{rows:material}
});
export function context(cfg,viewer,plugins) {
  const records=new Map(), tasks=new Map();
  const cap=map=>{if(map.size>=4) map.delete(map.keys().next().value);};
  const ctx={roots:cfg.roots,viewer,project:cfg.project,history(task) {
    need(keyOK(task),'task required');
    if(!tasks.has(task)) {
      cap(tasks);const v=show(cfg.ledger,cfg.project,task,viewer);
      tasks.set(task,new Map(v.history.map(e=>[e.command.id,e])));
    }
    return tasks.get(task);
  }, rows(s) {
    if(!records.has(s.key)) {
      cap(records);const p=Object.hasOwn(plugins,s.kind)?plugins[s.kind]:null; need(p && typeof p.rows==='function','unregistered source plugin');
      try { records.set(s.key,{value:p.rows(ctx,s)}); }
      catch(error) { records.set(s.key,{error}); }
    }
    const r=records.get(s.key); if(r.error) throw r.error; return r.value;
  }};
  return ctx;
}
