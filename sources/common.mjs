import { createHash } from 'node:crypto';
import { lstatSync, statSync, realpathSync, openSync, readFileSync, closeSync, fstatSync,
  constants } from 'node:fs';
import { relative, isAbsolute, join, sep } from 'node:path';

export const need = (v, m) => { if (!v) throw Error(m); };
export const digest = b => createHash('sha256').update(b).digest('hex');
export const decode = bytes => new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
export const keyOK = v => typeof v === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(v) && mask(v) === v;
export const M = '[已遮蔽]';
export function mask(s) {
  return s.replace(/-----BEGIN (?:[A-Z0-9 ]* )?PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9 ]* )?PRIVATE KEY-----|$)/gi,
    x => x.split('\n').map(() => M).join('\n'))
    .replace(/["']?(?:proxy-)?authorization["']?[ \t]*:[ \t]*(?:"[^"\r\n]*"|'[^'\r\n]*'|[^\r\n]*)/gi,M)
    .replace(/\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]+/gi,M)
    .replace(/["']?\b[\w.-]*(?:key|token|secret|password)[\w.-]*["']?[ \t]*[:=][ \t]*(?:"(?:\\[\s\S]|[^"\\])*(?:"|$)|'[^']*(?:'|$)|[^\s,;}\]]+)/gi,
      x => x.split('\n').map(() => M).join('\n'))
    .replace(/\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{10,}|gh[pousr]_[A-Za-z0-9_]{10,}|github_pat_[A-Za-z0-9_]{12,}|xox[baprs]-[A-Za-z0-9-]{10,}|AKIA[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35})\b/g,M)
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,M);
}
export const inside = (p,root) => {
  const rel = relative(root,p);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith('..'+sep);
};
// Register once at pairing; never re-pin the path from a seat request.
export function pinRoot(path) {
  need(isAbsolute(path),'absolute root required');
  const canonical = realpathSync(path), st = statSync(canonical,{bigint:true});
  need(st.isDirectory(),'not a directory');
  let marker=null;
  try {const g=lstatSync(join(canonical,'.git'),{bigint:true});
    need(g.isFile()||g.isDirectory(),'unsupported git marker');
    marker=String(g.dev)+':'+String(g.ino)+(g.isFile()?':'+digest(readSource(join(canonical,'.git'))):'');
  } catch(e) {if(e.code!=='ENOENT') throw e;}
  return {path:canonical,dev:String(st.dev),ino:String(st.ino),marker};
}
export function checkRoot(pin, project) {
  let now;
  try { now=pinRoot(pin.path); } catch {}
  need(now && now.path===pin.path && now.dev===pin.dev && now.ino===pin.ino && now.marker===pin.marker,
    'root binding changed; expected project '+project);
}
export function cwdIn(cwd,roots) {
  if (typeof cwd !== 'string' || !isAbsolute(cwd)) return false;
  try { const p=realpathSync(cwd); return statSync(p).isDirectory() && roots.some(r=>inside(p,r.path)); }
  catch { return false; }
}
export const MAX_BYTES = 32*1024*1024;
// Source catalog pins exact canonical files, not directories to crawl. Local
// host controls all parent dirs; reject symlinks on the path and non-files.
export function readSource(path) {
  need(isAbsolute(path),'absolute source path required');
  if (realpathSync(path)!==path || !lstatSync(path).isFile()) throw Error('source path is not a canonical file');
  const fd = openSync(path,constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st=fstatSync(fd);
    need(st.isFile() && st.size<=MAX_BYTES,'source size/type unsupported');
    const bytes=readFileSync(fd);
    need(bytes.length<=MAX_BYTES,'source too large');
    return bytes;
  } finally { closeSync(fd); }
}
export function missing() { const e=Error('original missing'); e.code='ENOENT'; throw e; }
export function safeFields(v) {
  if (typeof v==='string') return mask(v);
  if (Array.isArray(v)) return v.map(safeFields);
  if (v && typeof v==='object') return Object.fromEntries(Object.entries(v).map(([k,x])=>
    [mask(k),/key|token|secret|password|authorization|^sig$/i.test(k) && x!=null ? M : safeFields(x)]));
  return v;
}
export function time(v) {
  if (Number.isSafeInteger(v)) return v;
  if (typeof v==='string' && v.length) { const n=Date.parse(v); if(Number.isFinite(n)) return n; }
  return null;
}
