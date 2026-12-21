import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TextDecoder } from 'node:util';

// CLI: node ledger.mjs init DIR PROJECT OWNER     (DIR must not already exist)
//      node ledger.mjs append DIR PROJECT ACTOR   (one JSON command on stdin)
//      node ledger.mjs show DIR PROJECT TASK [VIEWER]
//      node ledger.mjs get DIR PROJECT TASK EVENT_ID [VIEWER]
// ACTOR and VIEWER are trusted launch arguments from the outer identity
// binding, NOT credentials. Give bots neither direct CLI launch nor
// directory access. PROJECT is what the caller expects the ledger to belong
// to; a mismatch is refused. Use a private local filesystem, not a
// shared/network-mounted SQLite file.

// Bumped on any incompatible change to the stored schema or command format.
// Stored in PRAGMA user_version and in meta.format; anything else is refused.
export const FORMAT = 2;

function need(ok, why) {
  if (!ok) throw new Error(why);
}
const ident = x => typeof x === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(x);
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const str = x => typeof x === 'string' && x.trim().length > 0;
const words = s => (s ? s.split(' ') : []);
// [required fields, optional fields]. `void` is '*' (all dispatches) or a
// strictly ascending list of dispatch ids (possibly empty: none).
const schema = new Map(Object.entries({
  say: ['scope text'], reply: ['ref text'], rule: ['prev rev void ref text'],
  dispatch: ['rev line gen role job seat', 'target reuse'],
  candidate: ['rev gen job seat cand ref text'],
  receipt: ['rev gen job seat cand work text'],
  counter: ['cand ref text', 'rev gen job seat'], ask: ['ref text'],
  judge: ['rev gen job seat cand receipt ref verdict text']
}));
const TUPLE = ['rev', 'gen', 'job', 'seat'];
function validate(actor, c) {
  need(ident(actor) && obj(c) && schema.has(c.kind), 'invalid actor or command');
  const [req, opt] = schema.get(c.kind);
  const fields = ['id', 'task', 'kind', ...words(req)], extra = words(opt);
  need(fields.every(k => Object.hasOwn(c, k)) &&
       Object.keys(c).every(k => fields.includes(k) || extra.includes(k)),
    'wrong command fields');
  for (const k of Object.keys(c)) {
    if (k === 'text') need(str(c[k]), 'empty text');
    else if (k === 'gen' || k === 'rev' || k === 'prev')
      need(Number.isSafeInteger(c[k]) && c[k] >= (k === 'prev' ? 0 : 1), k);
    else if (k === 'void')
      need(c[k] === '*' || (Array.isArray(c[k]) && c[k].every((x, i) =>
        ident(x) && (i === 0 || c[k][i - 1] < x))),
        'void must be "*" or a strictly ascending list of dispatch ids');
    else need(ident(c[k]), `invalid ${k}`);
  }
  if (c.kind === 'say') need(['main', 'aside'].includes(c.scope), 'scope');
  if (c.kind === 'receipt') need(['DONE', 'BLOCKED'].includes(c.work), 'work');
  if (c.kind === 'judge') need(['PASS', 'FAIL'].includes(c.verdict), 'verdict');
  if (c.kind === 'dispatch') {
    need(['dev', 'review'].includes(c.role), 'role must be dev or review');
    if (c.role === 'review')
      need(Object.hasOwn(c, 'target') && !Object.hasOwn(c, 'reuse'),
        'a review dispatch names its target candidate and reuses nothing');
    else need(!Object.hasOwn(c, 'target'), 'a dev dispatch has no review target');
  }
  if (c.kind === 'counter')
    need(TUPLE.every(k => Object.hasOwn(c, k)) || TUPLE.every(k => !Object.hasOwn(c, k)),
      'counter dispatch tuple must be complete or absent');
}
// Canonical for this flat schema: scalars plus validated, sorted id lists.
function key(actor, c) {
  return JSON.stringify([actor, Object.keys(c).sort().map(k => [k, c[k]])]);
}
function machine(owner) {
  need(ident(owner), 'owner');
  const seen = new Map(), tasks = new Map();
  function put(actor, c) {
    validate(actor, c);
    const sig = key(actor, c), old = seen.get(c.id);
    if (old) {
      need(old.sig === sig, 'event id conflict');
      return false;
    }
    let t = tasks.get(c.task);
    if (!t) {
      // lines: line -> { role, target, gen, job } (job = current dispatch)
      // jobs: job -> dispatch + { proposal, receipt, decision, decisionSeq }
      t = { rev: 0, rule: null, ruleSeq: 0, lines: new Map(), jobs: new Map(),
        candidates: new Set(), voided: new Set(), events: [] };
      tasks.set(c.task, t);
    }
    const seq = seen.size + 1;
    const ref = id => {
      const r = seen.get(id)?.event;
      need(r && r.command.task === c.task, 'missing or cross-task reference');
      return r.command;
    };
    const owned = () => need(actor === owner, 'owner required');
    // A correction must name the review it changes, directly or through
    // the question and counterexample that prompted the correction.
    const follows = (id, prior) => {
      while (id) {
        if (id === prior) return true;
        id = ref(id).ref;
      }
      return false;
    };
    const job = () => {
      const j = t.jobs.get(c.job);
      need(j && j.rev === c.rev && j.gen === c.gen && j.seat === c.seat,
        'dispatch tuple mismatch');
      return j;
    };
    // The candidate a seat of this dispatch may speak about.
    const subject = j => (j.role === 'dev' ? j.proposal : j.target);
    if (Object.hasOwn(c, 'ref')) ref(c.ref);
    switch (c.kind) {
      case 'rule':
        owned();
        need(c.prev === t.rev && c.rev === t.rev + 1, 'stale rule');
        if (c.void === '*') for (const id of t.jobs.keys()) t.voided.add(id);
        else {
          for (const id of c.void) need(t.jobs.has(id), `unknown dispatch in void list: ${id}`);
          for (const id of c.void) t.voided.add(id);
        }
        t.rev = c.rev; t.rule = c.id; t.ruleSeq = seq;
        break;
      case 'dispatch': {
        owned();
        const line = t.lines.get(c.line);
        need(c.rev === t.rev && c.gen === (line?.gen ?? 0) + 1 && !t.jobs.has(c.job),
          'stale or reused dispatch');
        need(!line || (line.role === c.role && line.target === c.target),
          'a line keeps its role and review target');
        if (c.role === 'review') need(t.candidates.has(c.target), 'unknown review target');
        if (c.reuse) need(t.candidates.has(c.reuse), 'unknown reused candidate');
        t.jobs.set(c.job, { ...c, proposal: null, receipt: null, decision: null, decisionSeq: 0 });
        t.lines.set(c.line, { role: c.role, target: c.target, gen: c.gen, job: c.job });
        break;
      }
      case 'candidate': {
        const j = job();
        need(actor === c.seat, 'wrong seat');
        need(j.role === 'dev', 'a review seat cannot deliver a candidate');
        // A job has no ordering field for competing builds. A replacement
        // needs a fresh dispatch so arrival order cannot revoke a review.
        need(!j.proposal, 'new dispatch required for replacement');
        need(!t.candidates.has(c.cand) || j.reuse === c.cand,
          'reused candidate (dispatch must explicitly reuse it)');
        j.proposal = c.cand; t.candidates.add(c.cand);
        break;
      }
      case 'receipt': {
        const j = job();
        need(actor === c.seat, 'wrong seat');
        need(subject(j) === c.cand, 'candidate mismatch');
        need(!j.receipt, 'second receipt');
        j.receipt = c.id;
        break;
      }
      case 'counter':
        // Anyone may raise a counterexample. With a dispatch tuple it is
        // filed as that seat's own finding on the candidate it covers.
        if (Object.hasOwn(c, 'job')) {
          const j = job();
          need(actor === c.seat, 'wrong seat');
          need(subject(j) === c.cand, 'candidate mismatch');
        } else need(t.candidates.has(c.cand), 'unknown candidate');
        break;
      case 'judge': {
        owned();
        const j = job();
        need(j.role === 'dev' && j.proposal === c.cand, 'candidate mismatch');
        need(live(t, c.job), 'stale judgment');
        need(j.receipt === c.receipt, 'wrong receipt');
        need(!j.decision || follows(c.ref, j.decision), 'stale review reference');
        need(c.verdict !== 'PASS' || ref(c.receipt).work === 'DONE',
          'cannot pass blocked work');
        j.decision = c.id; j.decisionSeq = seq;
        break;
      }
      // say/reply/ask carry evidence only, never an implicit rule or judgment.
    }
    const event = { actor, command: structuredClone(c), seq };
    seen.set(c.id, { sig, event }); t.events.push(event);
    return true;
  }
  // A dispatch is live while it is the current one on its line and no
  // owner rule has voided it.
  function live(t, id) {
    const j = t.jobs.get(id);
    return !!j && t.lines.get(j.line).job === id && !t.voided.has(id);
  }
  function view(task, viewer = owner) {
    need(ident(task), 'task');
    need(ident(viewer), 'viewer');
    const t = tasks.get(task), cmd = id => seen.get(id)?.event.command;
    if (!t) return {
      task, viewer, revision: 0, rule: null, assignment: null, generation: null,
      assignee: null, candidate: null, work: 'NO_RECEIPT', receipt: null,
      verdict: 'UNDECIDED', decision: null, decisionPredatesRule: false,
      lines: [], history: []
    };
    const isLive = id => live(t, id);
    const candLive = x => [...t.lines.values()].some(L => {
      const j = t.jobs.get(L.job);
      return isLive(L.job) && (L.role === 'review' ? L.target === x
        : j.proposal === x || j.reuse === x);
    });
    // Blind review: a review seat that has not yet filed its own receipt on
    // a candidate does not see other review seats' findings on it.
    const hidden = new Set(), blindTo = new Set();
    if (viewer !== owner) {
      const reviewers = new Map(); // cand -> Set(seat)
      for (const j of t.jobs.values()) if (j.role === 'review') {
        if (!reviewers.has(j.target)) reviewers.set(j.target, new Set());
        reviewers.get(j.target).add(j.seat);
      }
      for (const [x, seats] of reviewers) {
        if (!seats.has(viewer)) continue;
        const filed = t.events.some(({ actor, command: c }) => c.kind === 'receipt' &&
          actor === viewer && c.cand === x && t.jobs.get(c.job).role === 'review');
        if (filed) continue;
        for (const s of seats) if (s !== viewer) blindTo.add(x + '\0' + s);
      }
      for (const { actor, command: c } of t.events) {
        if ((c.kind === 'counter' || c.kind === 'receipt') && blindTo.has(c.cand + '\0' + actor))
          hidden.add(c.id);
        // Discussion that quotes a hidden record is hidden with it. The
        // owner's own rules and judgments stay visible.
        else if (c.ref && !['rule', 'judge'].includes(c.kind) && hidden.has(c.ref))
          hidden.add(c.id);
      }
    }
    const lines = [...t.lines].map(([line, L]) => {
      const j = t.jobs.get(L.job);
      const blind = L.role === 'review' && blindTo.has(L.target + '\0' + j.seat);
      const receipt = blind ? null : j.receipt;
      return {
        line, role: L.role, job: L.job, generation: j.gen, seat: j.seat,
        target: L.target ?? null, reuse: j.reuse ?? null, voided: t.voided.has(L.job),
        candidate: L.role === 'dev' ? j.proposal : L.target,
        work: blind ? 'HIDDEN' : cmd(receipt)?.work ?? 'NO_RECEIPT', receipt,
        verdict: L.role === 'dev' ? cmd(j.decision)?.verdict ?? 'UNDECIDED' : null,
        decision: j.decision,
        decisionPredatesRule: !!j.decision && j.decisionSeq < t.ruleSeq
      };
    });
    // The headline is the most recently dispatched live development line.
    const main = [...t.jobs.values()].reverse().find(j => j.role === 'dev' && isLive(j.job));
    const head = main ? lines.find(l => l.job === main.job) : null;
    return {
      task, viewer, revision: t.rev, rule: t.rule,
      assignment: head?.job ?? null, generation: head?.generation ?? null,
      assignee: head?.seat ?? null, candidate: head?.candidate ?? null,
      work: head?.work ?? 'NO_RECEIPT', receipt: head?.receipt ?? null,
      verdict: head?.verdict ?? 'UNDECIDED', decision: head?.decision ?? null,
      decisionPredatesRule: head?.decisionPredatesRule ?? false,
      lines,
      history: t.events.filter(e => !hidden.has(e.command.id))
        .map(({ actor, command: c, seq }) => ({
          seq, actor, command: structuredClone(c),
          obsolete: c.kind === 'rule' ? c.rev !== t.rev
            : c.kind === 'judge' ? !isLive(c.job) || t.jobs.get(c.job).decision !== c.id
            : c.kind === 'counter' && !Object.hasOwn(c, 'job') ? !candLive(c.cand)
            : Object.hasOwn(c, 'job') ? !isLive(c.job)
            : false
        }))
    };
  }
  // Direct lookup by task + event id. Independent of search ranking or of
  // how many later messages mention the id.
  function get(task, id, viewer = owner) {
    need(ident(task) && ident(id), 'task and event id');
    const rec = seen.get(id)?.event;
    need(rec && rec.command.task === task, `no event ${id} in task ${task}`);
    const entry = view(task, viewer).history.find(e => e.command.id === id);
    need(entry, `event ${id} is not visible to ${viewer}`);
    return { task, id, seq: entry.seq, actor: entry.actor, kind: entry.command.kind,
      text: entry.command.text ?? null, obsolete: entry.obsolete, command: entry.command };
  }
  return { put, view, get };
}

// Pure projection of ordered, externally bound envelopes. No input mutation.
export function project(owner, events, task, viewer = owner) {
  need(Array.isArray(events), 'events');
  const m = machine(owner);
  for (const e of events) m.put(e.actor, e.command);
  return m.view(task, viewer);
}

export function init(dir, project, owner) {
  need(ident(project), 'project');
  need(ident(owner), 'owner');
  mkdirSync(dir, { mode: 0o700 }); // exclusive: never bootstrap a missing old DB
  const db = new DatabaseSync(join(dir, 'ledger.sqlite'));
  try {
    db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
      BEGIN IMMEDIATE;
      PRAGMA user_version=${FORMAT};
      CREATE TABLE meta(format INTEGER NOT NULL, project TEXT NOT NULL, owner TEXT NOT NULL);
      CREATE TABLE events(seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL,
                          actor TEXT NOT NULL, body TEXT NOT NULL);`);
    db.prepare('INSERT INTO meta VALUES (?,?,?)').run(FORMAT, project, owner);
    db.exec('COMMIT');
  } finally { db.close(); }
}
function withLedger(dir, project, writable, fn) {
  need(ident(project), 'expected project id required');
  const file = join(dir, 'ledger.sqlite');
  need(lstatSync(dir).isDirectory(), 'not a ledger directory');
  const st = lstatSync(file);
  need(st.isFile() && st.size > 0, 'missing or truncated ledger');
  const db = new DatabaseSync(file, { readOnly: !writable });
  try {
    db.exec('PRAGMA busy_timeout=15000; PRAGMA synchronous=FULL;');
    db.exec(writable ? 'BEGIN IMMEDIATE' : 'BEGIN');
    // quick_check can accept a physically shortened last page. Check the
    // current file *after* acquiring the SQLite lock (DELETE journal mode).
    const { page_size } = db.prepare('PRAGMA page_size').get();
    const { page_count } = db.prepare('PRAGMA page_count').get();
    need(lstatSync(file).size === page_size * page_count, 'incomplete ledger pages');
    const checks = db.prepare('PRAGMA quick_check').all();
    need(checks.length === 1 && checks[0].quick_check === 'ok', 'damaged ledger');
    const { user_version } = db.prepare('PRAGMA user_version').get();
    need(user_version === FORMAT, `unsupported ledger format version ${user_version} ` +
      `(this program reads only format ${FORMAT}; no migration is attempted)`);
    const cols = db.prepare('PRAGMA table_info(meta)').all().map(r => r.name).join(',');
    need(cols === 'format,project,owner', `unsupported ledger format: meta columns ${cols}`);
    const meta = db.prepare('SELECT format, project, owner FROM meta').all();
    need(meta.length === 1 && meta[0].format === FORMAT, 'bad metadata or format version');
    need(meta[0].project === project,
      `project mismatch: ledger belongs to "${meta[0].project}", caller expected "${project}"`);
    const m = machine(meta[0].owner);
    let next = 1;
    for (const row of db.prepare('SELECT * FROM events ORDER BY seq').iterate()) {
      const c = JSON.parse(row.body);
      need(row.seq === next++ && c.id === row.id && m.put(row.actor, c),
        'damaged history');
    }
    const result = fn(m, db);
    db.exec('COMMIT');
    return result;
  } finally { db.close(); } // closing an uncommitted transaction rolls it back
}
export function append(dir, project, actor, command) {
  return withLedger(dir, project, true, (m, db) => {
    const fresh = m.put(actor, command);
    if (fresh) db.prepare('INSERT INTO events(id,actor,body) VALUES (?,?,?)')
      .run(command.id, actor, JSON.stringify(command));
    return { id: command.id, inserted: fresh };
  });
}
export function show(dir, project, task, viewer) {
  return withLedger(dir, project, false, m => m.view(task, viewer));
}
export function event(dir, project, task, id, viewer) {
  return withLedger(dir, project, false, m => m.get(task, id, viewer));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [op, dir, project, ...rest] = process.argv.slice(2);
    const usage = 'usage: init DIR PROJECT OWNER | append DIR PROJECT ACTOR | ' +
      'show DIR PROJECT TASK [VIEWER] | get DIR PROJECT TASK EVENT_ID [VIEWER]';
    const arity = { init: [1, 1], append: [1, 1], show: [1, 2], get: [2, 3] }[op];
    need(arity && dir && project && rest.length >= arity[0] && rest.length <= arity[1], usage);
    let result;
    if (op === 'init') { init(dir, project, rest[0]); result = { initialized: true, project }; }
    else if (op === 'show') result = show(dir, project, rest[0], rest[1]);
    else if (op === 'get') result = event(dir, project, rest[0], rest[1], rest[2]);
    else {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(0));
      result = append(dir, project, rest[0], JSON.parse(text)); // consume entire stdin before write
    }
    console.log(JSON.stringify(result));
  } catch (err) {
    console.error(String(err.message)); process.exitCode = 1;
  }
}
