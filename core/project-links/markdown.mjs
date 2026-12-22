// Project Links / Markdown v1. Unknown syntax remains addressable source.
const names = {
  repo: ['倉', '仓', 'repo', 'repository', '仓库', '倉庫', '代碼倉', '代码仓'],
  location: ['location', 'path', '位置', '路径', '路徑'],
  task: ['task', 'task id', '任务', '任務', '任務編號', '任务编号'],
  evidence: ['evidence', '证据', '證據'], req: ['r', '需求'],
  ac: ['ac', '验收', '驗收'], pack: ['包'], basis: ['依據', '依据'],
  done: ['完成條件', '完成条件']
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
  if (!/^[ \t]*\|.*\|[ \t]*$/.test(s) || /\\\||\\\x60/.test(s)) return null;
  const c=s.trim().slice(1,-1).split('|').map(v=>v.trim());
  // Allow embedded inline code, but never infer the columns of a row with
  // escaped pipes or a code span that crosses a cell boundary.
  for(const v of c) {
    let ticks=0;
    for(const m of v.matchAll(/\x60+/g)) {
      if(!ticks) ticks=m[0].length;
      else if(ticks===m[0].length) ticks=0;
    }
    if(ticks) return null;
  }
  return c;
}
const uncode = s=>s?.replace(/^(\x60+)([^\x60]+)\1$/, '$2');
function semantic(cell) {
  const x=uncode(cell).toLowerCase().replace(/^(证据|證據)\s*(?:（[^（）]+）|\([^()]+\))$/, '$1');
  return Object.keys(names).find(k=>names[k].includes(x)) ?? null;
}
function packId(cell) {
  const x=uncode(cell);
  if(!x) return null;
  const label=x.startsWith('**') ? /^\*\*([^*]+)\*\*(?=$|[ \t（(])/.exec(x)?.[1] : x;
  return /^N[0-9]+[A-Za-z]*(?=$|[ \t（(])/.exec(label ?? '')?.[0] ?? null;
}
function trailer(file,lines,ok) {
  const found=[];
  for(let i=lines.length-1;i>=0;i--) {
    if(!lines[i].trim()) continue;
    const m=ok[i] && /^((STATE|NEXT|FAILED)(?:[ \t]*:[ \t]*|[ \t]+))(.*)$/.exec(lines[i]);
    if(!m) break;
    found.push([m[2],{file,line:i+1,text:m[3],prefix:m[1]}]);
    if(found.length>3) return {};
  }
  if(found.reverse().map(x=>x[0]).join(' ')!=='STATE NEXT FAILED') return {};
  return Object.fromEntries(found);
}
const unsafe=Symbol('ambiguous task table');
export function parse(file, text) {
  const lines = rows(text), ok = live(lines), repos = [], tasks = [], requirements = [], decisions = [];
  const isChange = file.startsWith('changes/');
  let table = null, ambiguous=false;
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
    if (!c) {
      if(table?.isTask && /^[ \t]*\|/.test(s)) ambiguous=true;
      table=null;continue;
    }
    const sep = ok[i+1] && cells(lines[i+1]);
    if (sep && sep.length === c.length && sep.every(x=>/^:?-{3,}:?$/.test(x))) {
      const keys=c.map(semantic), known=keys.filter(Boolean);
      const isTask=isChange && keys.includes('evidence') && (keys.includes('task') || keys.includes('pack'));
      const invalid=new Set(known).size!==known.length || (isTask && keys.includes('task') && keys.includes('pack'));
      if(isTask && invalid) ambiguous=true;
      table={keys,isTask,invalid};
      i++;continue;
    }
    if(!table) continue;
    const {keys,isTask,invalid}=table;
    if(c.length!==keys.length) {
      if(isTask) ambiguous=true;
      table=null;continue;
    }
    if(invalid) continue;
    const at=k=>c[keys.indexOf(k)];
    if(file==='README.md' && at('repo') && at('location')) {
      const label=uncode(at('repo')), link=/^\[([^\]]+)\]\(([^()\s]+)\)$/.exec(label);
      repos.push({file,line,repo:link?.[1] ?? label,location:uncode(at('location'))});
    }
    if(isTask) {
      const packed=keys.includes('pack');
      const task=packed ? packId(at('pack')) : uncode(at('task'));
      if(!ident(task)) continue;
      const formal=packed ? refs([at('basis'),at('done'),at('req'),at('ac')].filter(Boolean).join(' '))
        : {r:refs(at('req') ?? '').r,ac:refs(at('ac') ?? '').ac};
      const {r,ac}=formal;
      const evidence=uncode(at('evidence'));
      tasks.push({file,line,task,evidence,cell:keys.indexOf('evidence'),
        r,ac,mapping:r.length || ac.length ? 'mapped' : '未对应需求'});
    }
  }
  const footer=isChange ? trailer(file,lines,ok) : {};
  const doc={file,lines,repos,tasks,requirements,decisions,footer};
  Object.defineProperty(doc,unsafe,{value:ambiguous});
  return doc;
}
export function replacement(doc, task, values) {
  const matches = doc.tasks.filter(t=>t.task===task);
  if (doc[unsafe] || matches.length!==1 || Object.keys(doc.footer).length!==3) throw Error('unrecognized or ambiguous change record');
  const t = matches[0], next = [...doc.lines], i = t.line-1;
  const parts = next[i].split('|'), pos = 1+t.cell, old = parts[pos];
  const evidence=old.trim();
  if(!evidence) {
    const split=Math.floor(old.length/2);
    parts[pos]=old.slice(0,split)+values.evidence+old.slice(split);
  } else if(uncode(evidence)!==values.evidence && !evidence.endsWith(' · '+values.evidence)) {
    const end=old.trimEnd().length;
    parts[pos]=old.slice(0,end)+' · '+values.evidence+old.slice(end);
  }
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
