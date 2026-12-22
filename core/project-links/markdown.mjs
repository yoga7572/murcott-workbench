// Project Links / Markdown v1. Unknown syntax remains addressable source.
const names = {
  repo: ['repo', 'repository', '仓库', '倉庫', '代碼倉', '代码仓'],
  location: ['location', 'path', '位置', '路径', '路徑'],
  task: ['task', 'task id', '任务', '任務', '任務編號', '任务编号'],
  evidence: ['evidence', '证据', '證據'], req: ['r', '需求'],
  ac: ['ac', '验收', '驗收']
};
export const ident = s => typeof s === 'string' && /^[A-Za-z0-9_.-]{1,128}$/.test(s) && s !== '.' && s !== '..';
export function refs(text) {
  const get = re => [...new Set(Array.from(text.matchAll(re), m => m[1]))];
  return {r:get(/(?<![A-Za-z0-9_-])(R[0-9]+)(?![A-Za-z0-9_-])/g),
    ac:get(/(?<![A-Za-z0-9_-])(AC-[0-9]+)(?![A-Za-z0-9_-])/g)};
}
export function rows(text) { return text.split(/\r\n|\n/); }
function live(lines) {
  let fence = null;
  return lines.map(s => {
    const m = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(s);
    if (fence) {
      if (m && m[1][0] === fence[0] && m[1].length >= fence.length && !m[2].trim()) fence = null;
      return false;
    }
    if (m) { fence = m[1]; return false; }
    return !/^(?: {4}|\t)/.test(s);
  });
}
function cells(s) {
  if (!/^[ \t]*\|.*\|[ \t]*$/.test(s) || /\\\|/.test(s)) return null;
  const c=s.trim().slice(1,-1).split('|').map(v=>v.trim());
  if(c.some(v=>v.includes('\x60') && !/^\x60[^\x60]+\x60$/.test(v))) return null;
  return c.map(v=>v.startsWith('\x60') ? v.slice(1,-1) : v);
}
export function parse(file, text) {
  const lines = rows(text), ok = live(lines), repos = [], tasks = [], requirements = [], decisions = [];
  const isChange = file.startsWith('changes/');
  let table = null;
  for (let i=0; i<lines.length; i++) {
    const s = lines[i], line = i+1;
    if (!ok[i]) { table = null; continue; }
    if (file.startsWith('prd/')) {
      const v = refs(s);
      if (v.r.length || v.ac.length) requirements.push({file,line,text:s,...v});
    }
    if (isChange) {
      const m = /^DECISION(-JSON)? (ledger:\S+): (.*)$/.exec(s);
      if (m) {
        let text=m[3];
        if(m[1]) {try{text=JSON.parse(text);}catch{text=null;}}
        if(typeof text==='string') decisions.push({file,line,source:m[2],text});
      }
    }
    const c = cells(s);
    if (!c) { table=null; continue; }
    const sep = ok[i+1] && cells(lines[i+1]);
    if (sep && sep.length === c.length && sep.every(x=>/^:?-{3,}:?$/.test(x))) {
      const keys = c.map(x=>Object.keys(names).find(k=>names[k].includes(x.toLowerCase())) ?? null);
      const known = keys.filter(Boolean);
      table = new Set(known).size === known.length ? keys : null;
      i++; continue;
    }
    if (!table || c.length !== table.length) { table=null; continue; }
    const at = k => c[table.indexOf(k)];
    if (file === 'README.md' && at('repo') && at('location')) {
      repos.push({file,line,repo:at('repo'),location:at('location')});
    }
    if (isChange && ident(at('task')) && table.includes('evidence')) {
      const r = refs(at('req') ?? '').r, ac = refs(at('ac') ?? '').ac;
      tasks.push({file,line,task:at('task'),evidence:at('evidence'),cell:table.indexOf('evidence'),
        r,ac,mapping:r.length || ac.length ? 'mapped' : '未对应需求'});
    }
  }
  let last = lines.length-1;
  while (last >= 0 && lines[last].trim() === '') last--;
  const footer = {};
  if (isChange && last>=2) for (const [j,k] of ['STATE','NEXT','FAILED'].entries()) {
    const i = last-2+j, m = ok[i] && new RegExp('^('+k+':[ \\t]*)(.*)$').exec(lines[i]);
    if (m) footer[k] = {file,line:i+1,text:m[2],prefix:m[1]};
  }
  return {file,lines,repos,tasks,requirements,decisions,footer};
}
export function replacement(doc, task, values) {
  const matches = doc.tasks.filter(t=>t.task===task);
  if (matches.length!==1 || Object.keys(doc.footer).length!==3) throw Error('unrecognized or ambiguous change record');
  const t = matches[0], next = [...doc.lines], i = t.line-1;
  const parts = next[i].split('|'), pos = 1+t.cell, old = parts[pos];
  const pad = /^([ \t]*).*?([ \t]*)$/.exec(old);
  parts[pos] = pad[1]+values.evidence+pad[2];
  next[i] = parts.join('|');
  for (const k of ['STATE','NEXT','FAILED']) {
    const f = doc.footer[k]; next[f.line-1] = f.prefix+values[k];
  }
  return next;
}
// Three lines of context; the virtual empty element after a final LF is not a line.
export function changeset(path, oldText, next) {
  const old = rows(oldText), eol = oldText.includes('\r\n') ? '\r\n' : '\n';
  if (oldText.replace(/\r\n/g,'').includes('\r') || (eol === '\r\n' && oldText.replace(/\r\n/g,'').includes('\n')))
    throw Error('unsupported mixed line endings');
  const n = old.length - Number(oldText.endsWith('\n')), ranges=[];
  for (let i=0;i<n;i++) if (old[i]!==next[i]) {
    const lo=Math.max(0,i-3), hi=Math.min(n,i+4), prev=ranges.at(-1);
    if (prev && lo<=prev[1]) prev[1]=hi; else ranges.push([lo,hi]);
  }
  if (!ranges.length) throw Error('no changes');
  const a = ['--- a/'+path, '+++ b/'+path], cr = eol === '\r\n' ? '\r' : '';
  for (const [lo,hi] of ranges) {
    a.push('@@ -'+(lo+1)+','+(hi-lo)+' +'+(lo+1)+','+(hi-lo)+' @@');
    for (let i=lo;i<hi;i++) {
      const mark=i===old.length-1 ? '\n\\ No newline at end of file' : cr;
      if (old[i]===next[i]) a.push(' '+old[i]+mark);
      else a.push('-'+old[i]+mark,'+'+next[i]+mark);
    }
  }
  return {text:next.join(eol),diff:a.join('\n')+'\n'};
}
