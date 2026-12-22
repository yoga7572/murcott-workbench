import * as fs from 'node:fs';
import {join,resolve,dirname,isAbsolute} from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
export const hash = s=>createHash('sha256').update(s).digest('hex');
const fail = () => { throw Error('source path or bytes changed / not isolated'); };
const ino = s => s.dev+':'+s.ino;
const ls = p=>fs.lstatSync(p,{bigint:true});
const stamp = s=>[ino(s),s.size,s.mtimeNs,s.ctimeNs].join('/');
const equal = (a,b)=>{ if (a!==b) fail(); };
const limit = 2*1024*1024;
export function relative(p) {
  if (typeof p!=='string' || !p || p.length>512 || /[\\:\x00-\x1f\x7f]/.test(p) ||
      p.split('/').some(s=>!s || s.startsWith('.'))) fail();
  return p;
}
export function anchor(p) {
  if (typeof p!=='string' || !isAbsolute(p) || resolve(p)!==p || fs.realpathSync(p)!==p) fail();
  const st=ls(p);
  if (!st.isDirectory()) fail();
  return Object.freeze({path:p,id:ino(st)});
}
function check(root) { equal(anchor(root.path).id,root.id); }
function directory(root, parts) {
  check(root);
  let p=root.path, ids=[root.id];
  for (const name of parts) {
    p=join(p,name);
    const s=ls(p);
    if (!s.isDirectory() || fs.realpathSync(p)!==p) fail();
    ids.push(ino(s));
  }
  return {path:p,chain:ids.join('/')};
}
export function read(root,rel) {
  const parts=relative(rel).split('/'), name=parts.pop(), dir=directory(root,parts);
  const p=join(dir.path,name), s=ls(p);
  if (!s.isFile() || s.nlink!==1n || s.size>BigInt(limit)) fail();
  const C=fs.constants, fd=fs.openSync(p,C.O_RDONLY|C.O_NOFOLLOW|C.O_NONBLOCK);
  try {
    equal(stamp(fs.fstatSync(fd,{bigint:true})),stamp(s));
    const bytes=Buffer.alloc(Number(s.size)); let n=0;
    while (n<bytes.length) {
      const got=fs.readSync(fd,bytes,n,bytes.length-n,n);
      if (!got) fail(); n+=got;
    }
    equal(stamp(fs.fstatSync(fd,{bigint:true})),stamp(s));
    equal(stamp(ls(p)),stamp(s)); equal(directory(root,parts).chain,dir.chain);
    const text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
    if (text.includes('\0') || text.startsWith('\uFEFF')) throw Error('unsupported source encoding');
    return {text, hash:hash(bytes), identity:dir.chain+'/'+ino(s), stamp:stamp(s), mode:Number(s.mode&511n)};
  } finally { fs.closeSync(fd); }
}
export function listMd(root,sub) {
  const out=[];
  const visit=parts=>{
    const d=directory(root,parts);
    for (const e of fs.readdirSync(d.path,{withFileTypes:true})) {
      if (e.name.startsWith('.')) continue;
      const names=[...parts,e.name], rel=relative(names.join('/'));
      if (e.isSymbolicLink()) continue; // never traverse
      if (e.isDirectory()) visit(names);
      else if (e.isFile() && e.name.endsWith('.md')) out.push(rel);
    }
    equal(directory(root,parts).chain,d.chain);
  };
  visit(relative(sub).split('/')); return out.sort();
}
function staged(root,parts,bytes,mode,commit) {
  const dir=directory(root,parts), tmp=join(dir.path,'.links-'+randomUUID());
  const fd=fs.openSync(tmp,'wx',0o600);
  const id=ino(fs.fstatSync(fd,{bigint:true}));
  try {
    fs.writeFileSync(fd,bytes,'utf8'); fs.fchmodSync(fd,mode); fs.fsyncSync(fd);
    const recheck=()=>{
      equal(directory(root,parts).chain,dir.chain);
      equal(ino(ls(tmp)),id);
    };
    recheck(); return commit(tmp,dir,recheck);
  } finally {
    fs.closeSync(fd);
    try {
      if (directory(root,parts).chain===dir.chain && ino(ls(tmp))===id) fs.unlinkSync(tmp);
    } catch (e) { if (e.code!=='ENOENT') throw e; }
  }
}
export function replace(root,rel,base,text) {
  const parts=relative(rel).split('/'), name=parts.pop();
  const compare=()=>{
    const now=read(root,rel); equal(now.identity,base.identity); equal(now.hash,base.hash);
    equal(now.mode,base.mode);equal(now.stamp,base.stamp);
  };
  if (Buffer.byteLength(text)>limit) fail();
  compare();
  const dir=directory(root,parts), lock=join(dir.path,'.links-lock-'+hash(rel));
  const fd=fs.openSync(lock,'wx',0o600), lockID=ino(fs.fstatSync(fd,{bigint:true}));
  try {
    compare();
    return staged(root,parts,text,base.mode,(tmp,d,checkStage)=>{
      compare(); checkStage(); equal(ino(ls(lock)),lockID); fs.renameSync(tmp,join(d.path,name));
    });
  } finally {
    fs.closeSync(fd);
    if(directory(root,parts).chain===dir.chain && ino(ls(lock))===lockID) fs.unlinkSync(lock);
  }
}
export function receive(root,text) {
  if (Buffer.byteLength(text)>limit) fail();
  const file=randomUUID()+'.md';
  staged(root,['inbox'],text,0o600,(tmp,d,checkStage)=>{
    checkStage(); fs.linkSync(tmp,join(d.path,file)); // exclusive publication, never overwrites
  });
  return 'inbox/'+file;
}
export function linkTree(tree,project) {
  check(tree); check(project);
  // Only this fixed dotfile is consulted. No git binary, config, or shell.
  const p=join(tree.path,'.gitignore'), s=ls(p);
  if (!s.isFile() || s.nlink!==1n || s.size>BigInt(limit)) fail();
  const fd=fs.openSync(p,fs.constants.O_RDONLY|fs.constants.O_NOFOLLOW|fs.constants.O_NONBLOCK);
  let lines;
  try {
    equal(stamp(s),stamp(fs.fstatSync(fd,{bigint:true})));
    lines=fs.readFileSync(fd,'utf8').split(/\r?\n/).filter(x=>x && !x.startsWith('#'));
    equal(stamp(s),stamp(ls(p)));
  } finally {fs.closeSync(fd);}
  // Do not guess the effect of a later negation.
  const rule=lines.lastIndexOf('/.meta');
  if (rule<0 || lines.slice(rule+1).some(x=>x.startsWith('!'))) throw Error('unambiguous /.meta ignore rule required');
  const link=join(tree.path,'.meta');
  check(tree); check(project);
  try {fs.symlinkSync(project.path,link,'dir'); return {created:true};}
  catch(e) {if(e.code!=='EEXIST') throw e;}
  if (!ls(link).isSymbolicLink() || resolve(dirname(link),fs.readlinkSync(link))!==project.path) fail();
  return {created:false};
}

// Nonrecursive watches: never let a recursive native watcher descend a symlink.
// Reconcile all directories on change. Slow fallback covers dropped OS events.
export function observe(root,notify,delay) {
  const watches=new Map();let soon=null,backup=null,closed=false;
  function stop(){closed=true;clearTimeout(soon);clearInterval(backup);
    for(const x of watches.values()) x.handle.close();watches.clear();}
  function changed(){
    if(closed || soon!==null) return;
    soon=setTimeout(()=>{soon=null;refresh();},delay);soon.unref?.();
  }
  function arm(){
    const wanted=new Map();
    function walk(parts){
      if(wanted.size>=256) return;
      const d=directory(root,parts);
      wanted.set(d.path,d.chain);
      if(wanted.size>=256 || !parts.length) return;
      for(const e of fs.readdirSync(d.path,{withFileTypes:true})){
        if(wanted.size>=256) break;
        if(e.isDirectory() && !e.name.startsWith('.'))walk([...parts,relative(e.name)]);
      }
    }
    try {walk([]);for(const sub of ['prd','changes'])walk([sub]);}catch{/* rescan reports unavailable */}
    for(const [p,x] of watches) if(wanted.get(p)!==x.chain){x.handle.close();watches.delete(p);}
    for(const [p,chain] of wanted) if(!watches.has(p)){
      try {
        const handle=fs.watch(p,{persistent:false,recursive:false},(_,name)=>{
          if(p!==root.path || !name || ['README.md','prd','changes'].includes(String(name))) changed();
        });
        watches.set(p,{chain,handle});
        handle.on('error',()=>{if(watches.get(p)?.handle===handle)watches.delete(p);handle.close();changed();});
      }catch{/* unsupported/limit: backup remains active */}
    }
  }
  function refresh(){if(!closed){arm();try{notify();}catch{stop();}}}
  arm();backup=setInterval(refresh,Math.max(2000,delay*10));backup.unref();return stop;
}
