import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { builtins, context, installCapture } from './plugins.mjs';
import { checkRoot, digest, mask, keyOK, need, safeFields } from './common.mjs';
export { pinRoot } from './common.mjs';
export { builtins } from './plugins.mjs';

export const VERSION=1;
const policy=c=>join(c.dir,'access.sqlite'), index=c=>join(c.dir,'index.sqlite');
const canon=x=>x===null || typeof x!=='object'?x:Array.isArray(x)?x.map(canon):
  Object.fromEntries(Object.keys(x).sort().map(k=>[k,canon(x[k])]));
const signature=s=>digest(JSON.stringify(canon(s)));
const count=n=>Number.isSafeInteger(n)&&n>=0;
function principal(c,p,owner=false) {
  need(keyOK(p?.viewer) && keyOK(p.project),'authenticated project and viewer required');
  need(keyOK(c.project) && keyOK(c.owner),'bound catalog required');
  need(p.project===c.project,'project mismatch: catalog belongs to '+c.project);
  if(owner) need(p.viewer===c.owner,'owner required');
}
function check(c) {
  need(isAbsolute(c.dir) && isAbsolute(c.ledger) && Array.isArray(c.roots) && c.roots.length,'explicit paths required');
  // Also inspect the authoritative ledger when a project has NO ledger sources.
  const lf=join(c.ledger,'ledger.sqlite'); regular(lf);
  const db=new DatabaseSync(lf,{readOnly:true});
  try {
    const rows=db.prepare('SELECT project,owner FROM meta').all(); need(rows.length===1,'invalid ledger');
    need(rows[0].project===c.project,'project mismatch: ledger belongs to '+rows[0].project);
    need(rows[0].owner===c.owner,'ledger owner mismatch');
  } finally {db.close();}
  for(const r of c.roots) checkRoot(r,c.project);
}
function regular(file) {
  need(realpathSync(file)===file && lstatSync(file).isFile(),'canonical regular file required');
}
function version(db,c) {
  const meta=db.prepare('SELECT v,project,owner FROM n4_meta').all();
  need(meta.length===1 && meta[0].v===VERSION,'unsupported N4 format');
  need(meta[0].project===c.project,'project mismatch: store belongs to '+meta[0].project);
  need(meta[0].owner===c.owner,'store owner mismatch');
}
function open(file,c,writable) {
  regular(file);
  const db=new DatabaseSync(file,{readOnly:!writable});
  try {db.exec('PRAGMA busy_timeout=10000'); version(db,c);
    if(file===policy(c)) need(db.prepare('SELECT binding FROM bound_roots').get()?.binding===signature(c.roots),
      'root enrollment mismatch: store belongs to '+c.project);
    return db;}
  catch(e) {db.close();throw e;}
}
function setup(db,c) {
  db.exec('CREATE TABLE n4_meta(v INTEGER NOT NULL, project TEXT NOT NULL, owner TEXT NOT NULL)');
  db.prepare('INSERT INTO n4_meta VALUES(?,?,?)').run(VERSION,c.project,c.owner);
}
export function initialize(c,p) {
  principal(c,p,true); check(c);
  mkdirSync(c.dir,{mode:0o700}); // exclusive, never resets existing permissions
  need(realpathSync(c.dir)===c.dir,'canonical private state dir required');
  const db=new DatabaseSync(policy(c));
  try {db.exec('BEGIN IMMEDIATE');setup(db,c);
    db.exec('CREATE TABLE bound_roots(binding TEXT NOT NULL); CREATE TABLE denied(origin TEXT,viewer TEXT,PRIMARY KEY(origin,viewer))');
    db.prepare('INSERT INTO bound_roots VALUES(?)').run(signature(c.roots));db.exec('COMMIT');}
  finally {db.close();}
}
export function captureTerminal(c,p,captureAtReceipt) {
  principal(c,p,true);check(c);
  const db=open(policy(c),c,false);db.close();
  return installCapture(c.cas,captureAtReceipt);
}
function catalog(c) {
  const map=new Map(); need(Array.isArray(c.sources),'source list required');
  for(const s of c.sources) {
    need(keyOK(s.key) && keyOK(s.kind) && keyOK(s.machine) && !map.has(s.key),'invalid or repeated source key');
    need(s.share===undefined || s.share==='project','bad share mode');
    if(s.anchor!==undefined) need(keyOK(s.anchor?.task)&&keyOK(s.anchor?.event),'invalid ledger anchor');
    map.set(s.key,{s,reg:signature(s)});
  }
  return map;
}
function mkRow(c,s,reg,slot,r) {
  need(keyOK(slot) && (typeof r.raw==='string'||r.raw instanceof Uint8Array) &&
    typeof r.body==='string' && (r.at==null||Number.isSafeInteger(r.at)),'invalid plugin row');
  const hash=digest(r.raw), origin=s.key+'/'+slot;
  const tag=signature([c.project,reg,slot,hash,r.loc,r.author??null,r.at??null,r.version??null,r.context??null]);
  const id=origin+'@'+tag, flat=mask(r.body), structured=mask(r.safe??r.body);
  // If flattening and structured/context redaction disagree, never keep a
  // fragment the other pass suppressed (e.g. a PEM split across CLI blocks).
  const text=flat!==r.body && structured!==flat && r.safe!==undefined ? '[redacted]' : structured;
  const meta={author:r.author??null,at:r.at??null,version:r.version??null,machine:s.machine,
    location:{source:s.key,...(s.file?{file:s.file}:{}),...r.loc}};
  const clean=safeFields(meta);
  const masked=!!r.indexMasked || text!==r.body || JSON.stringify(clean)!==JSON.stringify(meta);
  // Search the opaque original ID but not proofs or raw session envelopes.
  const terms=[id,clean.author,clean.version,s.key,s.kind,clean.location.path,text]
    .filter(x=>x!=null).join('\n').toLowerCase();
  return {origin,id,hash,terms,text,masked,meta:clean,binary:!!r.binary};
}
const schema='CREATE TABLE originals(n INTEGER PRIMARY KEY,origin TEXT UNIQUE NOT NULL,id TEXT UNIQUE NOT NULL,'+
  ' src TEXT NOT NULL,slot TEXT NOT NULL,reg TEXT NOT NULL,sha TEXT NOT NULL,at INTEGER,masked INTEGER NOT NULL,seek TEXT NOT NULL);'+
  'CREATE VIRTUAL TABLE words USING fts5(terms, tokenize="trigram case_sensitive 1")';
export function rebuild(c,p,plugins=builtins) {
  principal(c,p,true);check(c);
  const auth=open(policy(c),c,false);auth.close(); // missing authority NEVER implies allow
  const list=catalog(c); const f=index(c);

  try { regular(f); } catch(e) {if(e.code!=='ENOENT') throw e;
    try {lstatSync(f);throw Error('refuse dangling index path');} catch(e2){if(e2.code!=='ENOENT') throw e2;}
  }
  const db=new DatabaseSync(f),ctx=context(c,c.owner,plugins);
  try {
    db.exec('PRAGMA busy_timeout=10000; BEGIN IMMEDIATE');
    // Concurrent first builders serialize before deciding whether to initialize.
    if(!db.prepare('SELECT 1 FROM sqlite_master LIMIT 1').get()) {setup(db,c);db.exec(schema);}
    else version(db,c);
    db.exec('DELETE FROM originals; DELETE FROM words');
    const put=db.prepare('INSERT INTO originals VALUES(?,?,?,?,?,?,?,?,?,?)');
    const word=db.prepare('INSERT INTO words(rowid,terms) VALUES(?,?)');
    let n=0;
    for(const {s,reg} of list.values()) {
      for(const [slot,r] of ctx.rows(s)) {
        const a=mkRow(c,s,reg,slot,r);
        put.run(++n,a.origin,a.id,s.key,slot,reg,a.hash,r.at??null,Number(a.masked),JSON.stringify(safeFields(r.loc)));word.run(n,a.terms);
      }
    }
    db.exec('COMMIT');return {indexed:n};
  } finally {db.close();}
}
function originOf(id) {
  need(typeof id==='string','original ID required');
  const m=/^([^/@]+)\/([^/@]+)@[a-f0-9]{64}$/.exec(id);
  need(m && keyOK(m[1]) && keyOK(m[2]),'invalid original ID');return m[1]+'/'+m[2];
}
export function setAccess(c,p,{id,viewer,allowed}) {
  principal(c,p,true);check(c);
  need((viewer==='*' || keyOK(viewer)) && typeof allowed==='boolean','explicit grant target and decision required');
  const origin=originOf(id), db=open(policy(c),c,true);
  try {if(allowed) db.prepare('DELETE FROM denied WHERE origin=? AND viewer=?').run(origin,viewer);
    else db.prepare('INSERT OR IGNORE INTO denied VALUES(?,?)').run(origin,viewer);
  } finally {db.close();}
}
function access(c,p,scope) {
  principal(c,p);need(['project','all','wiki'].includes(scope),'invalid scope');
  if(scope!=='project') need(p.viewer===c.owner,'owner-only scope');check(c);
}
function read(c,p,scope,plugins,job) {
  access(c,p,scope);
  const auth=open(policy(c),c,false);
  try {
    auth.exec('BEGIN');
    const deny=auth.prepare("SELECT 1 FROM denied WHERE origin=? AND viewer IN (?, '*')");
    const db=open(index(c),c,false);
    try {
      db.exec('BEGIN');const cat=catalog(c),ctx=context(c,p.viewer,plugins);
      function inspect(row,direct=false) {
        const entry=cat.get(row.src);
        if(!entry || deny.get(row.origin,p.viewer)) return {status:'DENIED'};
        const {s,reg}=entry;
        if((scope==='wiki')!==(s.kind==='markdown' && s.area==='wiki')) return {status:'DENIED'};
        if(s.anchor) {
          const anchor=ctx.history(s.anchor.task).get(s.anchor.event);
          if(!anchor || anchor.redacted) return {status:'DENIED'};
        } else if(s.kind!=='ledger' && p.viewer!==c.owner && s.share!=='project') return {status:'DENIED'};
        if(reg!==row.reg) return {status:'CHANGED'};
        let r;
        try {const impl=Object.hasOwn(plugins,s.kind)?plugins[s.kind]:null;
          need(impl,'unknown source plugin');
          r=direct && impl.read?impl.read(ctx,s,row.slot,JSON.parse(row.seek)):ctx.rows(s).get(row.slot);}
        catch(e) {if(e.code==='ENOENT') return {status:'MISSING'};
          if(e.code==='SOURCE_CHANGED') return {status:'CHANGED'};
          if(['EACCES','EPERM','ELOOP'].includes(e.code)) return {status:'DENIED'};
          // Corrupt/binary-unexpected/replaced input must never serve cached text.
          if(s.kind==='ledger') throw e;
          return {status:'UNREADABLE'};}
        if(!r) return {status:s.kind==='ledger'?'DENIED':'CHANGED'};
        const a=mkRow(c,s,reg,row.slot,r);
        if(a.id!==row.id||a.hash!==row.sha) return {status:'CHANGED'};
        return {status:'OK',a,r,kind:s.kind};
      }
      return job(db,inspect,cat);
    } finally {db.close();}
  } finally {auth.close();}
}
const display=(c,x)=>({project:c.project,id:x.a.id,kind:x.kind,sha256:x.a.hash,
  ...x.a.meta,masked:x.a.masked,binary:x.a.binary});
function lookup(db,inspect,id,direct) {
  const row=db.prepare('SELECT * FROM originals WHERE origin=?').get(originOf(id));
  if(!row) return {status:'NOT_FOUND'};
  const x=inspect(row,typeof direct==='function'?direct(row):direct);
  if(x.status!=='OK') return x;
  return row.id===id?x:{status:'CHANGED'};
}
export function get(c,p,id,{scope='project',plugins=builtins}={}) {
  return read(c,p,scope,plugins,(db,inspect)=>{
    const x=lookup(db,inspect,id,true);if(x.status!=='OK') return x;
    return {status:'OK',...display(c,x),...(x.a.binary && !x.a.masked?{bytes:Buffer.from(x.r.raw)}:{text:x.a.binary?'[redacted]':x.a.text})};
  });
}
function cmp(a,b,key='id') {
  const time=(b.at??-Infinity)-(a.at??-Infinity);
  return time || (a.project<b.project?-1:a.project>b.project?1:a[key]<b[key]?-1:a[key]>b[key]?1:0);
}
function queryOne(c,p,q,long,limit,scope,plugins) {
  return read(c,p,scope,plugins,(db,inspect)=>{
    const stmt=db.prepare('SELECT o.* FROM words JOIN originals o ON o.n=words.rowid WHERE '+
      (long?'words MATCH ?':'instr(words.terms,?)>0')+' ORDER BY o.at DESC,o.id ASC');
    const hits=[];let total=0;
    for(const row of stmt.iterate(long?'"'+q.replaceAll('"','""')+'"':q)) {
      const x=inspect(row);if(x.status!=='OK'||!x.a.terms.includes(q)) continue;
      total++;if(hits.length<limit) hits.push({...display(c,x),snippet:x.a.text.slice(0,180)});
    }
    return {total,hits};
  });
}
function selection(c,p,scope,others) {
  principal(c,p);need(Array.isArray(others),'other catalogs must be an array');
  need(scope==='all' || !others.length,'other catalogs require all scope');
  const catalogs=[c,...others],seen=new Set();
  // Cross-project selection is a host operation, never a viewer supplied in request JSON.
  for(const x of catalogs) {
    need(!seen.has(x.project),'duplicate project');seen.add(x.project);
    access(x,{project:x.project,viewer:p.viewer},scope);
  }
  return catalogs;
}
export function search(c,p,query,{scope='project',limit=25,others=[],plugins=builtins}={}) {
  need(typeof query==='string' && query.length>0 && !query.includes('\0'),'literal nonempty query required');
  need(count(limit)&&limit<=500,'invalid search options');
  const catalogs=selection(c,p,scope,others);
  let total=0;const pool=[],q=query.toLowerCase(),long=[...query].length>=3;
  for(const x of catalogs) {
    const part=queryOne(x,{project:x.project,viewer:p.viewer},q,long,limit,scope,plugins);
    total+=part.total;pool.push(...part.hits);
  }
  const hits=pool.sort(cmp).slice(0,limit);
  return {total,shown:hits.length,truncated:total>hits.length,hits};
}

const cliKind=kind=>kind==='claude'||kind==='codex';
function sessionKey(c,x) {
  if(!cliKind(x.kind) || !Array.isArray(x.r.group)) return null;
  return signature([c.project,x.kind,x.a.meta.location.source,x.r.group]);
}
function listOne(c,p,scope,plugins) {
  return read(c,p,scope,plugins,(db,inspect,cat)=>{
    const from=db.prepare('SELECT * FROM originals WHERE src=?'), sessions=new Map();
    for(const {s} of cat.values()) {
      if(!cliKind(s.kind)) continue;
      for(const row of from.iterate(s.key)) {
        const x=inspect(row);if(x.status!=='OK') continue;
        const id=sessionKey(c,x),line=x.r.loc.line;if(!id || !count(line) || line===0) continue;
        let g=sessions.get(id);
        if(!g) {
          g={session:id,project:c.project,kind:x.kind,machine:x.a.meta.machine,
            at:null,count:0,latestId:null,line:0};
          sessions.set(id,g);
        }
        g.count++;
        const at=x.a.meta.at;
        if(at!==null && (g.at===null || at>g.at)) g.at=at;
        if(line>g.line) {g.line=line;g.latestId=x.a.id;}
      }
    }
    return [...sessions.values()].map(({line,...g})=>g);
  });
}
export function listSessions(c,p,{scope='project',limit=25,others=[],plugins=builtins}={}) {
  need(count(limit)&&limit<=500,'invalid session list limit');
  const catalogs=selection(c,p,scope,others), rows=[];
  for(const x of catalogs) {
    for(const row of listOne(x,{project:x.project,viewer:p.viewer},scope,plugins)) rows.push(row);
  }
  rows.sort((a,b)=>cmp(a,b,'session'));
  const total=rows.length,sessions=rows.slice(0,limit);
  return {total,shown:sessions.length,truncated:sessions.length<total,sessions};
}
function position(c,x) {
  const loc=x.r.loc;
  if(cliKind(x.kind)) {
    const group=sessionKey(c,x);
    return group&&count(loc.line)&&loc.line>0?{group,order:loc.line}:null;
  }
  if(x.kind==='ledger' && count(loc.seq) && loc.seq>0) return {group:loc.task,order:loc.seq};
  if(x.kind==='git' && loc.path && count(loc.line) && loc.line>0)
    return {group:JSON.stringify([loc.commit,loc.path]),order:loc.line};
  return null;
}
function contextPreview(c,x) {
  const snippet=x.a.text.slice(0,360).replace(/[\uD800-\uDBFF]$/u,'');
  return {...display(c,x),snippet,textTruncated:snippet.length<x.a.text.length};
}
export function getContext(c,p,id,{scope='project',before=3,after=3,plugins=builtins}={}) {
  need(count(before)&&before<=50 && count(after)&&after<=50,'invalid context radius (0–50)');
  return read(c,p,scope,plugins,(db,inspect,cat)=>{
    // Scan entry and neighbours through a single operation-local view, so the
    // anchor and context use the same loaded source bytes and current rights.
    const x=lookup(db,inspect,id,row=>row.slot==='commit' && cat.get(row.src)?.s.kind==='git');
    if(x.status!=='OK') return x;
    const anchor=contextPreview(c,x), pos=position(c,x), left=[], right=[];
    let prevCount=0,nextCount=0;
    if(pos) {
      const stmt=db.prepare('SELECT * FROM originals WHERE src=? ORDER BY n');
      for(const row of stmt.iterate(x.a.meta.location.source)) {
        if(row.id===id) continue;
        const y=inspect(row);if(y.status!=='OK') continue;
        const near=position(c,y);
        if(!near || near.group!==pos.group || near.order===pos.order) continue;
        if(near.order<pos.order) {
          prevCount++; if(before===0 || (left.length===before && near.order<=left.at(-1).n)) continue;
          left.push({y,n:near.order});left.sort((a,b)=>b.n-a.n);
          if(left.length>before) left.pop();
        } else {
          nextCount++; if(after===0 || (right.length===after && near.order>=right.at(-1).n)) continue;
          right.push({y,n:near.order});right.sort((a,b)=>a.n-b.n);
          if(right.length>after) right.pop();
        }
      }
    }
    return {status:'OK',anchor,before:left.reverse().map(({y})=>contextPreview(c,y)),
      after:right.map(({y})=>contextPreview(c,y)),truncatedBefore:prevCount>before,truncatedAfter:nextCount>after};
  });
}
