import {keys, obj, id, nat, dir, need, readSource} from './records.mjs';

const metrics = [...keys,'elapsedMs'];
const blank = x => x == null || (obj(x) &&
  [null,Object.prototype].includes(Object.getPrototypeOf(x)) && Object.keys(x).length === 0);
function stop(code) { throw Object.assign(new Error(code),{code}); }

function accumulator() {
  return {dispatches:0,unobserved:0,uncertain:0,requests:0,spans:0,
    fields:Object.fromEntries(metrics.map(k=>[k,{sum:0,known:0,missing:0}])),
    models:new Set(),missingModel:false};
}
function add(a,r) {
  if (r) { if (r.basis === 'request') a.requests++; else a.spans++; }
  else a.unobserved++;
  for (const k of metrics) {
    const n = (k === 'elapsedMs' ? r?.elapsedMs : r?.usage[k]) ?? null;
    const f = a.fields[k];
    if (n === null) f.missing++;
    else { f.known++; f.sum += n; need(nat(f.sum)); }
  }
  if (r?.model) a.models.add(r.model); else a.missingModel = true;
}
function summary(a) {
  const fields = Object.fromEntries(metrics.map(k=>{
    const {known,missing,sum} = a.fields[k];
    return [k,{value:known && !missing && !a.uncertain ? sum : null,observed:known ? sum : null,missing}];
  }));
  return {dispatches:a.dispatches,unobservedDispatches:a.unobserved,
    possiblyUnassigned:a.uncertain,requests:a.requests,spans:a.spans,fields,models:[...a.models],
    model:!a.uncertain && !a.missingModel && a.models.size === 1 ? [...a.models][0] : null};
}
function get(map,key,make) {
  if (!map.has(key)) map.set(key,make());
  return map.get(key);
}
function projectReport(b) {
  need(Array.isArray(b.dispatches) && Array.isArray(b.sources));
  const ids = new Set(), sessions = new Map(), groups = new Map(), work = [];
  const tasks = new Map(), rows = [], unassigned = [], notices = [];
  for (const d of b.dispatches) {
    need(obj(d) && d.project === b.project && id(d.task) && id(d.seat) && id(d.dispatch) &&
      !ids.has(d.dispatch) && ['claude','codex','external'].includes(d.cli));
    ids.add(d.dispatch);
    if (d.cli !== 'external') {
      need(dir(d.cwd) && nat(d.startMs) && nat(d.endMs) && d.startMs < d.endMs &&
        (d.session == null || id(d.session)));
      const dirs = get(groups,d.cli,()=>new Map());
      get(dirs,d.cwd,()=>[]).push(d);
    }
    const t = get(tasks,d.task,()=>({a:accumulator(),seats:new Map()}));
    const s = get(t.seats,d.seat,()=>({a:accumulator(),runs:[]}));
    const run = {d,a:accumulator()};
    s.runs.push(run);
    const accs = [t.a,s.a,run.a];
    for (const a of accs) a.dispatches++;
    work.push({d,accs,seen:false});
  }
  const dispatchWork = new Map(work.map(w=>[w.d.dispatch,w]));
  for (const src of b.sources) {
    need(obj(src) && src.project === b.project);
    const names = get(sessions,src.cli,()=>new Set());
    need(!names.has(src.session)); names.add(src.session);
    const read = readSource(src);
    for (const n of read.notices) notices.push(n);
    for (const r of read.rows) {
      let reason = null, match;
      if (!r.cwd) reason = 'missing-cwd';
      else if (r.atMs === null || r.fromMs === null) reason = 'missing-time';
      else {
        const group = groups.get(r.cli)?.get(r.cwd) ?? [];
        const possible = group.filter(d=>(d.session == null || d.session === r.session) &&
          d.startMs <= r.atMs && r.fromMs < d.endMs);
        if (possible.length === 0) reason = 'no-match';
        else if (possible.length > 1) reason = 'overlap';
        else if (possible[0].startMs > r.fromMs || possible[0].endMs <= r.atMs) reason = 'crosses-window';
        else match = possible[0];
      }
      if (reason) {
        unassigned.push({...r,reason});
        // An ambiguous observation is never split, assigned or counted twice.
        // Flag potentially affected summaries even when other reads did match.
        if (reason !== 'no-match') {
          const affected = new Set();
          for (const {d,accs} of work) if (d.cli === r.cli &&
              (d.session == null || d.session === r.session) && (!r.cwd || d.cwd === r.cwd) &&
              (r.atMs === null || d.startMs <= r.atMs) && (r.fromMs === null || r.fromMs < d.endMs))
            for (const a of accs) affected.add(a);
          for (const a of affected) a.uncertain++;
        }
        continue;
      }
      const w = dispatchWork.get(match.dispatch);
      w.seen = true;
      for (const a of w.accs) add(a,r);
      rows.push({...r,task:match.task,seat:match.seat,dispatch:match.dispatch});
    }
  }
  for (const w of work) if (!w.seen) for (const a of w.accs) add(a,null);
  const counts = {};
  for (const n of notices) counts[n.reason] = (counts[n.reason] ?? 0) + 1;
  const skipped = notices.filter(n=>!['duplicate','baseline-only'].includes(n.reason)).length;
  return {version:1,project:b.project,rows,unassigned,skipped,counts,notices,
    tasks:[...tasks].map(([task,t])=>({task,...summary(t.a),
      seats:[...t.seats].map(([seat,s])=>({seat,...summary(s.a),
        runs:s.runs.map(({d,a})=>({dispatch:d.dispatch,cli:d.cli,...summary(a)}))}))}))};
}

// Compose once at the trusted host boundary. Must not be passed in an HTTP body.
export function createUsageAdapter(loadProject) {
  need(typeof loadProject === 'function');
  return function usage(request) {
    const who = request?.identity;
    if (!obj(who) || !id(who.project) || !id(who.actor) || who.role !== 'owner') stop('FORBIDDEN');
    if (request.path !== '/usage') stop('NOT_FOUND');
    if (!blank(request.query) || !blank(request.body)) stop('BAD_REQUEST');
    const b = loadProject(who.project);
    if (!obj(b) || b.project !== who.project || b.owner !== who.actor) stop('FORBIDDEN');
    return projectReport(b);
  };
}
