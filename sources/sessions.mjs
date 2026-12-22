import { createHash } from 'node:crypto';
import { digest,cwdIn, decode, readSource, time, safeFields, M } from './common.mjs';

const own=(o,k)=>o && Object.hasOwn(o,k);
// Keep message/tool fragments, NOT the whole session envelope or credentials
// from runtime metadata. Never run a command or interpret a tool result.
function fragments(x) {
  if(typeof x==='string') return x;
  if(Array.isArray(x)) return x.map(fragments).filter(Boolean).join('\n');
  if(!x || typeof x!=='object') return '';
  return ['text','content','message','output','arguments','input'].filter(k=>own(x,k))
    .map(k=>k==='input' && typeof x[k]==='object' ? JSON.stringify(x[k]) : fragments(x[k])).join('\n');
}
function place(r) {
  const places=[]; if(own(r,'cwd')) places.push(r.cwd);
  if(own(r.payload,'cwd')) places.push(r.payload.cwd);
  return {present:places.length>0,cwd:places.length && places.every(x=>typeof x==='string' && x===places[0])?places[0]:null};
}
function rowAt(kind,raw,r,roots,loc,inherited,session) {
  const explicit=place(r),p=r.payload;
  const cwd=explicit.present?explicit.cwd:kind==='codex'?inherited:null;
  if(!cwdIn(cwd,roots)) return null;
  let payload, role, version;
  if(kind==='claude') {
    if(!['assistant','user','system'].includes(r.type)) return null;
    payload=r.message?.content??r.content; role=r.message?.role??r.type; version=r.uuid??r.sessionId;
  } else {
    if(!p || !['response_item','event_msg'].includes(r.type)) return null;
    payload=p.content??p.message??p.output??p.arguments??p.text;
    role=p.role??p.type??r.type; version=r.id??session;
  }
  const body=fragments(payload); if(!body) return null;
  const safe=fragments(safeFields(payload));
  // Provider IDs are grouping inputs, never returned as session handles.
  // With no usable Codex boundary, don't join otherwise unrelated orphan rows.
  const present=v=>typeof v==='string' && v.length>0;
  const group=kind==='claude' ? (present(r.sessionId)?['id',r.sessionId]:['file']) :
    present(session)?['id',session]:loc.sessionAt!==null?['boundary',loc.sessionAt]:['record',loc.offset];
  return {raw,body,safe,group,indexMasked:safe!==body || safe.includes(M),
    author:typeof role==='string'?role:null,at:time(r.timestamp),version:typeof version==='string'?version:null,
    context:cwd,loc};
}
function lineAt(bytes,offset) {
  const nl=bytes.indexOf(10,offset);return bytes.subarray(offset,nl<0?bytes.length:nl);
}
function parsed(raw) {try {
  const r=JSON.parse(decode(raw));return r && typeof r==='object' && !Array.isArray(r)?r:null;
} catch {return null;}}
export function sessionRows(kind,bytes,roots) {
  const rows=new Map(), prefix=createHash('sha256');
  let inherited=null, session=null, ctxAt=null, sessionAt=null, offset=0,line=0;
  while(offset<bytes.length) {
    const from=offset,raw=lineAt(bytes,from),r=parsed(raw);line++;
    offset=Math.min(bytes.length,from+raw.length+1);
    if(!r) {inherited=null;session=null;ctxAt=null;sessionAt=null;}
    else if(kind==='codex' && (r.type==='session_meta'||r.type==='turn_context')) {
      inherited=place(r).cwd;ctxAt=from;
      if(r.type==='session_meta') {session=r.payload?.id??null;sessionAt=from;}
    } else {
      const loc={line,offset:from,length:raw.length,ctxAt,sessionAt};
      const row=rowAt(kind,raw,r,roots,loc,inherited,session);
      if(row) {loc.prefix=prefix.copy().digest('hex');rows.set('L'+line,row);}
    }
    prefix.update(bytes.subarray(from,offset));
  }
  return rows;
}
export const sessionPlugin = kind => ({
  rows(ctx,s) {return sessionRows(kind,readSource(s.file),ctx.roots);},
  read(ctx,s,slot,loc) {
    const bytes=readSource(s.file),{offset,length,ctxAt,sessionAt}=loc;
    if(slot!=='L'+loc.line || offset>=bytes.length || digest(bytes.subarray(0,offset))!==loc.prefix) return null;
    const raw=lineAt(bytes,offset),r=parsed(raw);if(raw.length!==length || !r) return null;
    const prev=ctxAt===null?null:parsed(lineAt(bytes,ctxAt));
    const session=sessionAt===null?null:parsed(lineAt(bytes,sessionAt))?.payload?.id;
    return rowAt(kind,raw,r,ctx.roots,loc,prev?place(prev).cwd:null,session??null);
  }
});
