// Internal: only examines the explicitly supplied, redacted text.
export const keys = ['input','output','cacheRead','cacheWrite','reasoningOutput','total'];
export const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
export const id = x => typeof x === 'string' && x.length > 0 && x.trim() === x;
export const nat = x => Number.isSafeInteger(x) && x >= 0;
export function need(ok) { if (!ok) throw new TypeError('invalid usage archive'); }
export function dir(x) {
  return x === '/' || (id(x) && x.startsWith('/') &&
    !x.includes('\0') && x.slice(1).split('/').every(p => p && p !== '.' && p !== '..'));
}
const codex = ['input_tokens','output_tokens','cached_input_tokens',null,'reasoning_output_tokens','total_tokens'];
const claude = ['input_tokens','output_tokens','cache_read_input_tokens','cache_creation_input_tokens',null,null];
function vector(raw, fields) {
  if (!obj(raw)) return null;
  const v = fields.map(k => k && Object.hasOwn(raw,k) ? raw[k] : null);
  if (v.every(x => x === null) || !v.every(x => x === null || nat(x))) return null;
  return v;
}
function stamp(row,mark) {
  if (mark && Object.hasOwn(mark,'atMs')) return mark.atMs;
  const s = row.timestamp;
  if (typeof s !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(s)) return null;
  const n = Date.parse(s);
  // Reject calendar rollover (e.g. February 30); never use machine timezone.
  return nat(n) && new Date(n).toISOString().slice(0,19) === s.slice(0,19) ? n : null;
}
function delta(now,old) {
  return now.map((x,i) => x === null || old[i] === null ? null : x-old[i]);
}

// No I/O and no store or caller identity. The only public read route is in index.mjs.
export function readSource(s) {
  need(obj(s) && ['claude','codex'].includes(s.cli) && id(s.session) &&
    (s.cwd === null || dir(s.cwd)) && typeof s.jsonl === 'string');
  const lines = s.jsonl.split(/\r?\n/);
  const marks = new Map(), seen = new Map(), rows = [], notices = [];
  need(s.marks === undefined || Array.isArray(s.marks));
  for (const m of s.marks ?? []) {
    need(obj(m) && nat(m.line) && m.line > 0 && m.line <= lines.length &&
      lines[m.line-1].trim() && !marks.has(m.line));
    for (const k of ['atMs','elapsedMs']) need(!Object.hasOwn(m,k) || m[k] === null || nat(m[k]));
    need(!Object.hasOwn(m,'cwd') || m.cwd === null || dir(m.cwd));
    // A fixed source directory is an assertion about the entire stream.
    need(s.cwd === null || !Object.hasOwn(m,'cwd') || m.cwd === s.cwd);
    marks.set(m.line,m);
  }
  const note = (line,reason) => notices.push({session:s.session,cli:s.cli,line,reason});
  let prev = null, highTime = null, reanchor = false, broken = false;
  for (let i=0; i<lines.length; i++) {
    if (!lines[i].trim()) continue;
    const line = i+1, mark = marks.get(line);
    let raw;
    try { raw = JSON.parse(lines[i]); } catch { note(line,'bad-json'); continue; }
    if (!obj(raw)) { note(line,'unknown-record'); continue; }
    const at = stamp(raw,mark);
    const pointCwd = mark && Object.hasOwn(mark,'cwd') ? mark.cwd : s.cwd;
    const item = (v,basis,from=at) => ({
      cli:s.cli,session:s.session,line,cwd:basis === 'request' ? pointCwd : s.cwd,fromMs:from,atMs:at,basis,
      usage:Object.fromEntries(keys.map((k,j)=>[k,v[j]])),
      elapsedMs:basis === 'request' ? mark?.elapsedMs ?? null : null,
      model:basis === 'request' && s.cli === 'claude' && id(raw.message?.model) ? raw.message.model : null
    });
    if (s.cli === 'claude' && raw.type === 'assistant') {
      const v = vector(raw.message?.usage,claude);
      if (!v) { note(line,'invalid-usage'); continue; }
      const req = raw.message.id;
      if (id(req) && seen.has(req)) {
        const first = seen.get(req);
        if (first.bad || !first.v.every((x,j)=>x === v[j])) {
          if (!first.bad) { rows[first.index] = null; note(first.line,'conflicting-request'); first.bad = true; }
          note(line,'conflicting-request');
        } else note(line,'duplicate');
        continue;
      }
      if (id(req)) seen.set(req,{v,line,index:rows.length,bad:false});
      rows.push(item(v,'request')); continue;
    }
    if (s.cli !== 'codex' || raw.type !== 'event_msg' || raw.payload?.type !== 'token_count') {
      note(line,'unknown-record'); continue;
    }
    if (broken) { note(line,'counter-discontinuity'); continue; }
    const info = raw.payload.info;
    const last = vector(info?.last_token_usage,codex), total = vector(info?.total_token_usage,codex);
    if ((!last && !total) || (!total && info?.total_token_usage != null) ||
        (!last && info?.last_token_usage != null)) {
      note(line,'invalid-usage'); continue;
    }
    if (at !== null && highTime !== null && at < highTime) {
      note(line,'out-of-order'); continue;
    }
    if (at !== null) highTime = at;
    if (!total) { rows.push(item(last,'request')); reanchor = true; continue; }
    if (last && delta(total,last).some(x=>x !== null && x < 0)) {
      broken = true; note(line,'counter-discontinuity'); continue;
    }
    const old = prev;
    prev = {v:total,at};
    if (reanchor) {
      // Per-request-only rows were already counted; the transition cannot
      // establish how much of this cumulative snapshot they represent.
      reanchor = false; note(line,'reanchor'); continue;
    }
    if (old) {
      const d = delta(total,old.v);
      const anchor = d[5] ?? (d[0] !== null && d[1] !== null ? Math.sign(d[0])+Math.sign(d[1]) : null);
      if (d.some(x=>x !== null && x < 0) || (anchor === 0 && d.some(x=>x > 0))) {
        broken = true; note(line,'counter-discontinuity'); continue;
      }
      if (anchor === 0) { note(line,'duplicate'); continue; }
      if (anchor === null && !d.some(x=>x > 0)) { note(line,'indeterminate-snapshot'); continue; }
      if (!last) { rows.push(item(d,'cumulative-delta',old.at)); continue; }
      const extra = delta(d,last);
      if (extra.some(x=>x !== null && x < 0)) {
        broken = true; note(line,'counter-discontinuity'); continue;
      }
      if (extra.some(x=>x > 0)) rows.push(item(extra,'cumulative-remainder',old.at));
    }
    if (last) rows.push(item(last,'request'));
    else note(line,'baseline-only');
  }
  return {rows:rows.filter(Boolean),notices};
}
