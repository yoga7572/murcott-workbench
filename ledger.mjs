import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { TextDecoder } from 'node:util';

// CLI: node ledger.mjs init DIR OWNER          (DIR must not already exist)
//      node ledger.mjs append DIR ACTOR       (one JSON command on stdin)
//      node ledger.mjs show DIR TASK
// ACTOR is a trusted launch argument from the outer identity binding, NOT
// a credential. Give bots neither direct CLI launch nor directory access.
// Use a private local filesystem, not a shared/network-mounted SQLite file.

function need(ok, why) {
  if (!ok) throw new Error(why);
}
const ident = x => typeof x === 'string' && /^[a-zA-Z0-9_.:-]{1,128}$/.test(x);
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const str = x => typeof x === 'string' && x.trim().length > 0;
const schema = new Map(Object.entries({
  say: 'scope text', reply: 'ref text', rule: 'prev rev ref text',
  dispatch: 'rev gen job seat', candidate: 'rev gen job seat cand ref text',
  receipt: 'rev gen job seat cand work text',
  counter: 'rev gen job seat cand ref text', ask: 'ref text',
  judge: 'rev gen job seat cand receipt ref verdict text'
}));
function validate(actor, c) {
  need(ident(actor) && obj(c) && schema.has(c.kind), 'invalid actor or command');
  const fields = ['id', 'task', 'kind', ...schema.get(c.kind).split(' ')];
  need(Object.keys(c).length === fields.length &&
       fields.every(k => Object.hasOwn(c, k)), 'wrong command fields');
  for (const k of fields) {
    if (k === 'text') need(str(c[k]), 'empty text');
    else if (k === 'gen' || k === 'rev' || k === 'prev')
      need(Number.isSafeInteger(c[k]) && c[k] >= (k === 'prev' ? 0 : 1), k);
    else need(ident(c[k]), `invalid ${k}`);
  }
  if (c.kind === 'say') need(['main', 'aside'].includes(c.scope), 'scope');
  if (c.kind === 'receipt') need(['DONE', 'BLOCKED'].includes(c.work), 'work');
  if (c.kind === 'judge') need(['PASS', 'FAIL'].includes(c.verdict), 'verdict');
}
// Canonical for this flat, scalar-only command schema.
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
      t = { rev: 0, gen: 0, job: null, cand: null, rule: null,
        decision: null, jobs: new Map(), candidates: new Map(),
        receipts: new Map(), events: [] };
      tasks.set(c.task, t);
    }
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
    };
    const candidate = () => {
      job();
      need(t.candidates.get(c.cand)?.job === c.job, 'candidate mismatch');
    };
    if (Object.hasOwn(c, 'ref')) ref(c.ref);
    switch (c.kind) {
      case 'rule':
        owned();
        need(c.prev === t.rev && c.rev === t.rev + 1, 'stale rule');
        t.rev = c.rev; t.rule = c.id;
        t.job = t.cand = t.decision = null;
        break;
      case 'dispatch':
        owned();
        need(c.rev === t.rev && c.gen === t.gen + 1 && !t.jobs.has(c.job),
          'stale or reused dispatch');
        t.jobs.set(c.job, { ...c }); t.gen = c.gen; t.job = c.job;
        t.cand = t.decision = null;
        break;
      case 'candidate':
        job();
        need(actor === c.seat && !t.candidates.has(c.cand),
          'wrong seat or reused candidate');
        // A job has no ordering field for competing builds. A replacement
        // needs a fresh dispatch so arrival order cannot revoke a review.
        need(!t.jobs.get(c.job).proposal, 'new dispatch required for replacement');
        t.jobs.get(c.job).proposal = c.cand;
        t.candidates.set(c.cand, { ...c });
        if (t.job === c.job) { t.cand = c.cand; t.decision = null; }
        break;
      case 'receipt':
        candidate();
        need(actor === c.seat && !t.receipts.has(c.cand),
          'wrong seat or second receipt');
        t.receipts.set(c.cand, c.id);
        break;
      case 'counter':
        candidate();
        break;
      case 'judge':
        owned(); candidate();
        need(t.job === c.job && t.cand === c.cand, 'stale judgment');
        need(t.receipts.get(c.cand) === c.receipt, 'wrong receipt');
        need(!t.decision || follows(c.ref, t.decision), 'stale review reference');
        need(c.verdict !== 'PASS' || ref(c.receipt).work === 'DONE',
          'cannot pass blocked work');
        t.decision = c.id;
        break;
      // say/reply/ask carry evidence only, never an implicit rule or judgment.
    }
    const event = { actor, command: { ...c } };
    seen.set(c.id, { sig, event }); t.events.push(event);
    return true;
  }
  function view(task) {
    need(ident(task), 'task');
    const t = tasks.get(task), cmd = id => seen.get(id)?.event.command;
    const receipt = t?.receipts.get(t.cand);
    return {
      task, revision: t?.rev ?? 0, rule: t?.rule ?? null,
      assignment: t?.job ?? null, generation: t?.jobs.get(t.job)?.gen ?? null,
      assignee: t?.jobs.get(t.job)?.seat ?? null, candidate: t?.cand ?? null,
      work: cmd(receipt)?.work ?? 'NO_RECEIPT', receipt: receipt ?? null,
      verdict: cmd(t?.decision)?.verdict ?? 'UNDECIDED', decision: t?.decision ?? null,
      history: (t?.events ?? []).map(({ actor, command: c }) => ({
        actor, command: { ...c },
        obsolete: (Object.hasOwn(c, 'rev') && c.rev !== t.rev) ||
          (Object.hasOwn(c, 'job') && c.job !== t.job) ||
          (Object.hasOwn(c, 'cand') && c.cand !== t.cand) ||
          (c.kind === 'judge' && c.id !== t.decision)
      }))
    };
  }
  return { put, view };
}

// Pure projection of ordered, externally bound envelopes. No input mutation.
export function project(owner, events, task) {
  need(Array.isArray(events), 'events');
  const m = machine(owner);
  for (const e of events) m.put(e.actor, e.command);
  return m.view(task);
}

export function init(dir, owner) {
  need(ident(owner), 'owner');
  mkdirSync(dir, { mode: 0o700 }); // exclusive: never bootstrap a missing old DB
  const db = new DatabaseSync(join(dir, 'ledger.sqlite'));
  try {
    db.exec(`PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL;
      BEGIN IMMEDIATE;
      CREATE TABLE meta(owner TEXT NOT NULL);
      CREATE TABLE events(seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL,
                          actor TEXT NOT NULL, body TEXT NOT NULL);`);
    db.prepare('INSERT INTO meta VALUES (?)').run(owner);
    db.exec('COMMIT');
  } finally { db.close(); }
}
function withLedger(dir, writable, fn) {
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
    const owners = db.prepare('SELECT owner FROM meta').all();
    need(owners.length === 1, 'bad metadata');
    const m = machine(owners[0].owner);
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
export function append(dir, actor, command) {
  return withLedger(dir, true, (m, db) => {
    const fresh = m.put(actor, command);
    if (fresh) db.prepare('INSERT INTO events(id,actor,body) VALUES (?,?,?)')
      .run(command.id, actor, JSON.stringify(command));
    return { id: command.id, inserted: fresh };
  });
}
export function show(dir, task) {
  return withLedger(dir, false, m => m.view(task));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const [op, dir, arg, ...extra] = process.argv.slice(2);
    need(dir && arg && extra.length === 0, 'usage: init DIR OWNER | append DIR ACTOR | show DIR TASK');
    let result;
    if (op === 'init') { init(dir, arg); result = { initialized: true }; }
    else if (op === 'show') result = show(dir, arg);
    else if (op === 'append') {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(0));
      result = append(dir, arg, JSON.parse(text)); // consume entire stdin before write
    } else throw new Error('unknown operation');
    console.log(JSON.stringify(result));
  } catch (err) {
    console.error(String(err.message)); process.exitCode = 1;
  }
}
