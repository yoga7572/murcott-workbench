import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, lstatSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TextDecoder } from 'node:util';
import { pointerSafe } from './ledger-index.mjs';
import { ident, ordered, tier3, verifyDevice, WIRE_VERSION } from './ledger-auth.mjs';
import { fields, checkField, registry, newPolicy, applyPolicy, administrative, summary } from './ledger-n2.mjs';

// CLI: node core/ledger.mjs init DIR PROJECT OWNER     (DIR must not already exist)
//      node core/ledger.mjs append DIR PROJECT ACTOR   (one JSON command on stdin)
//      node core/ledger.mjs show DIR PROJECT TASK VIEWER
//      node core/ledger.mjs get DIR PROJECT TASK EVENT_ID VIEWER
// ACTOR and VIEWER are trusted launch arguments from the outer identity
// binding, NOT credentials. Give bots neither direct CLI launch nor
// directory access. PROJECT is what the caller expects the ledger to belong
// to; a mismatch is refused. Use a private local filesystem, not a
// shared/network-mounted SQLite file.

// Bumped on any incompatible change to the stored schema or command format.
// Stored in PRAGMA user_version and in meta.format; anything else is refused.
export const FORMAT = 4;
export const PROTOCOL = WIRE_VERSION;
const exact = (args, n) => need(args.length === n, `expected exactly ${n} arguments`);

function need(ok, why) {
  if (!ok) throw new Error(why);
}
const obj = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const str = x => typeof x === 'string' && x.trim().length > 0;
const words = s => (s ? s.split(' ') : []);
// [required fields, optional fields]. `void` is '*' (all dispatches) or a
// strictly ascending list of job identifiers (possibly empty: none).
const schema = new Map(Object.entries({
  say: ['scope text'], reply: ['ref text'], rule: ['prev rev void ref text'],
  dispatch: ['rev line gen role job seat', 'target reuse checks'], // checks: commands the host may run
  candidate: ['rev gen job seat cand ref text'],
  receipt: ['rev gen job seat work text', 'cand'], // cand is absent only when BLOCKED before delivery
  counter: ['cand ref text', 'rev gen job seat format'], ask: ['ref text'],
  judge: ['rev gen job seat cand receipt ref verdict text', 'check'], ...fields
}));
const TUPLE = ['rev', 'gen', 'job', 'seat'];
function validate(actor, c) {
  need(ident(actor) && obj(c) && schema.has(c.kind), 'invalid actor or command');
  const [req, opt] = schema.get(c.kind);
  const fields = ['id', 'task', 'kind', ...words(req)], extra = words(opt);
  if (tier3(c)) extra.push('sig');
  need(fields.every(k => Object.hasOwn(c, k)) &&
       Object.keys(c).every(k => fields.includes(k) || extra.includes(k)),
    'wrong command fields');
  for (const k of Object.keys(c)) {
    if (checkField(c,k)) continue;
    if (k === 'text') need(str(c[k]), 'empty text');
    else if (k === 'gen' || k === 'rev' || k === 'prev')
      need(Number.isSafeInteger(c[k]) && c[k] >= (k === 'prev' ? 0 : 1), k);
    else if (k === 'void')
      need(c[k] === '*' || (Array.isArray(c[k]) && Array.from(c[k]).every((x, i) =>
        ident(x) && (i === 0 || c[k][i - 1] < x))),
        'void must be "*" or a strictly ascending list of job identifiers');
    else need(ident(c[k]), `invalid ${k}`);
  }
  if (c.kind === 'say') need(['main', 'aside'].includes(c.scope), 'scope');
  if (c.kind === 'receipt') need(['DONE', 'BLOCKED'].includes(c.work), 'work');
  if (c.kind === 'judge') need(['PASS', 'FAIL'].includes(c.verdict), 'verdict');
  if (c.kind === 'counter' && Object.hasOwn(c,'format')) need(c.format === 'plain', 'counterexample format');
  if (c.kind === 'dispatch') {
    need(['dev', 'review'].includes(c.role), 'role must be dev or review');
    if (c.role === 'review')
      need(Object.hasOwn(c, 'target') && !Object.hasOwn(c, 'reuse'),
        'a review dispatch names its target candidate and reuses nothing');
    else need(!Object.hasOwn(c, 'target'), 'a dev dispatch has no review target');
  }
  if (['counter','comment'].includes(c.kind))
    need(TUPLE.every(k => Object.hasOwn(c, k)) || TUPLE.every(k => !Object.hasOwn(c, k)),
      'dispatch tuple must be complete or absent');
}
// Normalize only omission of the optional signature on a tier-3 command.
// Reject a present undefined/non-JSON field via validation, not serialization.
function snapshot(input) {
  const c = structuredClone(input);
  if (obj(c) && tier3(c) && !Object.hasOwn(c,'sig')) c.sig = null;
  return c;
}
function key(actor,c) { return JSON.stringify([actor,ordered(c)]); }
function machine(projectId,owner,verify) {
  need(ident(owner), 'owner');
  const seen = new Map(), tasks = new Map();
  const devices = registry(projectId,owner,verify);
  // N3 supplies an already authenticated binding; tokens never enter the DB.
  function checkAssignment(actor,c,b) {
    const bad = () => { const e=Error('assignment scope mismatch or expired'); e.code='ASSIGNMENT_SCOPE'; throw e; };
    if (!obj(b) || Object.keys(b).sort().join(',') !== 'job,line,project,seat,task' ||
        !Object.values(b).every(ident) || !ident(actor) || actor === owner || b.seat !== actor ||
        b.project !== projectId || b.task !== c.task || c.seat !== actor || c.job !== b.job ||
        !['candidate','receipt','comment','counter'].includes(c.kind)) bad();
    const t = tasks.get(b.task), j = t?.jobs.get(b.job);
    if (!j || j.line !== b.line || j.seat !== actor || j.gen !== c.gen || j.rev !== c.rev) bad();
    // A matching repeat of an already committed scoped event has no effect.
    // N3 must still authenticate the credential before asking the ledger.
    const old = seen.get(c.id);
    if (old && old.sig === key(actor,c) && old.event.assignment &&
        key(actor,old.event.assignment) === key(actor,b)) return;
    if (!live(t,b.job) || j.receipt) bad();
  }
  function put(actor, c, assignment = null, stored = false) {
    if (assignment !== null) checkAssignment(actor,c,assignment);
    validate(actor, c);
    if (projectId === null)
      need(!Object.hasOwn(fields,c.kind) && (!tier3(c) || c.sig === null),'bound project required');
    const sig = key(actor, c), old = seen.get(c.id);
    if (old) {
      need(old.sig === sig, 'event id conflict');
      return false;
    }
    // Admission only: credential shapes grow, and a stored ID must keep replaying.
    need(stored || pointerSafe(c.id),'event id must be a non-secret pointer');
    let t = tasks.get(c.task);
    if (!t) {
      // lines: line -> { role, target, gen, job } (job = current dispatch)
      // jobs: job -> dispatch + { proposal, receipt, decision, decisionSeq }
      t = { rev: 0, rule: null, ruleSeq: 0, lines: new Map(), jobs: new Map(),
        candidates: new Set(), voided: new Set(), events: [], ...newPolicy() };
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
    const unsigned = devices.authorization(actor,c);
    applyPolicy(t,c,actor,owner,ref);
    switch (c.kind) {
      case 'rule':
        owned();
        need(c.prev === t.rev && c.rev === t.rev + 1, 'stale rule');
        if (c.void === '*') for (const id of t.jobs.keys()) t.voided.add(id);
        else {
          for (const id of c.void) if (!t.jobs.has(id)) {
            const wrong = seen.get(id)?.event.command;
            if (wrong?.task === c.task && wrong.kind === 'dispatch')
              throw Error('void expects job "' + wrong.job + '", not dispatch event id "' + id + '"');
            throw Error('unknown dispatch job in void list: ' + id);
          }
          for (const id of c.void) t.voided.add(id);
        }
        t.rev = c.rev; t.rule = c.id; t.ruleSeq = seq;
        break;
      case 'dispatch': {
        owned();
        const line = t.lines.get(c.line);
        const other = seen.get(c.job)?.event.command;
        need(!(other?.task === c.task && other.kind === 'dispatch') && !t.jobs.has(c.id),
          'dispatch event id collides with another dispatch job');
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
        need(!j.proposal && !j.receipt, 'new dispatch required for replacement');
        need(!t.candidates.has(c.cand) || j.reuse === c.cand,
          'reused candidate (dispatch must explicitly reuse it)');
        j.proposal = c.cand; j.proposalId = c.id; t.candidates.add(c.cand);
        break;
      }
      case 'receipt': {
        const j = job();
        need(actor === c.seat, 'wrong seat');
        need((subject(j) ?? undefined) === c.cand, 'candidate mismatch');
        need(c.cand || c.work === 'BLOCKED', 'a completed receipt names its candidate');
        need(!j.receipt, 'second receipt');
        j.receipt = c.id;
        break;
      }
      case 'comment':
        if (Object.hasOwn(c,'job')) {
          const j = job();
          need(actor === c.seat,'wrong seat');
          need(live(t,j.job) && !j.receipt,'inactive comment assignment');
        }
        break;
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
        if (c.check) {
          const evidence = ref(c.check);
          need(evidence.kind === 'check' && evidence.job === c.job && evidence.cand === c.cand &&
            evidence.results?.length, 'wrong check for judgment');
        }
        need(!j.decision || follows(c.ref, j.decision), 'stale review reference');
        need(c.verdict !== 'PASS' || ref(c.receipt).work === 'DONE',
          'cannot pass blocked work');
        j.decision = c.id; j.decisionSeq = seq;
        break;
      }
      case 'check': {
        // What the host found on this commit. It may only report the commands
        // of the owner's own dispatch, in that order and all of them.
        owned();
        const j = job();
        need(j.role === 'dev' && j.proposal === c.cand && j.proposalId === c.ref, 'candidate mismatch');
        need(Object.hasOwn(c, 'results') !== Object.hasOwn(c, 'reason'), 'a check has results or a reason');
        need(!c.results || c.results.length === j.checks?.length &&
          c.results.every((r, i) => r.command === j.checks[i]), 'check differs from the dispatched commands');
        break;
      }
      // say/reply/ask carry evidence only, never an implicit rule or judgment.
    }
    devices.apply(c);
    const event = { actor, command: structuredClone(c), seq, unsigned, assignment };
    seen.set(c.id, { sig, event }); t.events.push(event);
    return true;
  }
  // A dispatch is live while it is the current one on its line and no
  // owner rule has voided it.
  function live(t, id) {
    const j = t.jobs.get(id);
    return !!j && t.lines.get(j.line).job === id && !t.voided.has(id);
  }
  function view(task, viewer) {
    exact(arguments, 2);
    need(ident(task) && ident(viewer), 'task and viewer required');
    const t = tasks.get(task);
    const base = { protocol: PROTOCOL, task, viewer, revision: t?.rev ?? 0, rule: t?.rule ?? null,
      assignment: null, generation: null, assignee: null, candidate: null, work: 'NO_RECEIPT',
      receipt: null, verdict: 'UNDECIDED', decision: null, decisionPredatesRule: false,
      hiddenCount: 0, redactedCount: 0, lines: [], history: [],
      n2:summary([],devices.inventory,viewer === owner) };
    if (!t) return base;
    const jobs = [...t.jobs.values()];
    const active = j => live(t, j.job);
    const current = jobs.filter(active);
    const liveCandidates = new Set(current.map(j => j.role === 'review' ? j.target : j.proposal)
      .filter(Boolean));
    // Replaced/voided reviewers cannot use their old receipts to open another
    // seat's work. If a seat holds parallel jobs on x, ALL live x jobs must be in.
    const myTargets = new Set(jobs.filter(j => j.role === 'review' && j.seat === viewer)
      .map(j => j.target));
    const locked = new Set();
    for (const x of myTargets) {
      const mine = current.filter(j => j.role === 'review' && j.target === x && j.seat === viewer);
      if (viewer !== owner && (!mine.length || mine.some(j => !j.receipt))) locked.add(x);
    }
    // Build attribution in event order (never borrow a FUTURE commission).
    const commissions = new Map(), delivered = new Map(), proposals = new Map(), metadata = new Map();
    const taint = new Set(), hidden = new Set(), redacted = new Set();
    let revision = 0;
    const reviewAt = (seat, cand) => commissions.get(seat)?.get(cand);
    for (const { actor, command: c, seq, unsigned, assignment } of t.events) {
      if (c.kind === 'rule') revision = c.rev;
      const direct = t.jobs.get(c.job);
      if (c.kind === 'dispatch' && direct.role === 'review') {
        if (!commissions.has(c.seat)) commissions.set(c.seat, new Map());
        commissions.get(c.seat).set(c.target, direct);
      }
      if (c.kind === 'candidate') { delivered.set(c.cand,direct); proposals.set(c.job,c.cand); }
      const parent = metadata.get(c.ref);
      const assignments = commissions.get(actor);
      const discussion = ['say','reply','ask','comment'].includes(c.kind);
      const cand = c.cand ?? c.target ?? (c.kind === 'dispatch' ? c.reuse : null)
        ?? (c.kind === 'comment' && direct ? (direct.role === 'review' ? direct.target : proposals.get(direct.job)) : null)
        ?? parent?.cand ?? (discussion && assignments?.size === 1 ? assignments.keys().next().value : null);
      const commission = reviewAt(actor, cand);
      const inherited = t.jobs.get(parent?.job);
      // A drive-by counter has a candidate but no commission: a development
      // provenance is displayed when known.
      const bound = direct ?? (c.kind === 'counter' ? commission : null);
      const source = bound ?? (discussion ? commission : null) ??
        (c.kind === 'counter' ? delivered.get(c.cand) : inherited);
      const obsolete = c.kind === 'rule' ? c.rev !== t.rev
        : c.kind === 'judge' ? !active(direct) || direct.decision !== c.id
        : c.kind === 'counter' ? !liveCandidates.has(c.cand) // about the candidate, whoever reviews it now
        : bound ? !active(bound) : false;
      const meta = { cand, job: source?.job ?? null, line: source?.line ?? null,
        dispatchRevision: source?.rev ?? null, revision,
        commissioned: c.kind === 'counter' && !!commission,
        predatesRule: seq < t.ruleSeq, dispatchPredatesRule: !!source && source.rev < t.rev,
        obsolete };
      // revision is the rule in force WHEN the record was written (not the
      // potentially older revision of its job). Rule zero means pre-decision.
      metadata.set(c.id, meta);
      const ownCommission = commissions.get(actor);
      const scoped = ['counter','receipt','candidate','dispatch','judge'].includes(c.kind);
      // Discussion has no authoritative candidate scope. A public ref is not
      // a license to publish a peer reviewer's free text while either is blind.
      // Seats that are not blind can read a peer's finding and repeat it, so once
      // a peer reviews a locked candidate, only the owner is still heard on it.
      const official = actor === owner && ['dispatch','rule','judge'].includes(c.kind);
      const relayable = x => locked.has(x) && (ownCommission?.has(x) ||
        actor !== owner && [...commissions].some(([seat,on]) => seat !== viewer && on.has(x)));
      const peer = viewer !== owner && actor !== viewer && !official &&
        (scoped && cand ? (c.kind === 'counter' ? relayable(cand) : locked.has(cand) && !!ownCommission?.has(cand))
          : [...locked].some(relayable));
      const undisclosed = c.kind === 'judge' && locked.has(cand);
      const denied = viewer !== owner && (administrative(c.kind) || t.access.get(viewer)?.get(c.id) === false);
      const quoted = taint.has(c.ref) || taint.has(c.receipt);
      let command = structuredClone(c);
      if (c.kind === 'rule' && quoted && !denied) {
        // The text is the owner's own and binds every seat; only its pointer to
        // concealed evidence goes. The rule itself therefore taints nothing.
        delete command.ref; delete command.sig;
        Object.assign(meta, {cand:null, job:null, line:null, dispatchRevision:null,
          dispatchPredatesRule:false});
      } else if (denied || peer || quoted || undisclosed) {
        taint.add(c.id);
        if (!denied && !undisclosed && c.kind === 'judge') {
          redacted.add(c.id);
          delete command.text; delete command.ref; delete command.receipt; delete command.sig;
        } else hidden.add(c.id);
      }
      base.history.push({ seq, actor, command, ...meta, unsigned,
        ...(assignment && !redacted.has(c.id) ? {assignment:structuredClone(assignment)} : {}), redacted: redacted.has(c.id) });
    }
    base.history = base.history.filter(e => !hidden.has(e.command.id));
    base.n2 = summary(base.history,devices.inventory,viewer === owner);
    // Before submission even a count or a verdict tells what others found.
    base.redactedCount = locked.size ? null : redacted.size;
    base.hiddenCount = locked.size ? null : hidden.size + redacted.size;
    const visible = new Map(base.history.map(e => [e.command.id,e]));
    const lines = [...t.lines].map(([line, L]) => {
      const j = t.jobs.get(L.job);
      const blind = L.role === 'review' && locked.has(L.target) && j.seat !== viewer;
      const report = visible.get(j.receipt);
      const receipt = blind ? null : report?.command.id ?? null;
      const decision = visible.get(j.decision);
      const proposal = L.role === 'review' ? L.target :
        (visible.has(j.proposalId) ? j.proposal : null);
      return { line, role: L.role, job:j.job, generation:j.gen, seat:j.seat,
        target:L.target ?? null, reuse:j.reuse ?? null, voided:t.voided.has(j.job),
        revision:j.rev, dispatchPredatesRule:j.rev < t.rev, candidate:proposal,
        work:blind || (j.receipt && !report) ? 'HIDDEN' : report?.command.work ?? 'NO_RECEIPT',
        receipt, receiptPredatesRule:!!receipt && report.predatesRule,
        verdict:L.role === 'dev' ? locked.has(j.proposal) ? 'HIDDEN' : decision?.command.verdict ?? 'UNDECIDED' : null,
        decision:decision?.command.id ?? null, decisionPredatesRule:!!decision?.predatesRule };
    });
    const main = current.findLast(j => j.role === 'dev');
    const head = main && lines.find(l => l.job === main.job);
    return { ...base, assignment:head?.job ?? null, generation:head?.generation ?? null,
      assignee:head?.seat ?? null, candidate:head?.candidate ?? null, work:head?.work ?? 'NO_RECEIPT',
      receipt:head?.receipt ?? null, verdict:head?.verdict ?? 'UNDECIDED',
      decision:head?.decision ?? null, decisionPredatesRule:head?.decisionPredatesRule ?? false, lines };
  }
  function get(task,id,viewer) {
    exact(arguments,3);
    need(ident(task) && ident(id) && ident(viewer),'task, event id and viewer required');
    const rec = seen.get(id)?.event;
    need(rec && rec.command.task === task,`no event ${id} in task ${task}`);
    const entry = view(task,viewer).history.find(e => e.command.id === id);
    need(entry,`event ${id} is not visible to ${viewer}`);
    return { protocol:PROTOCOL, task, id, ...entry, kind:entry.command.kind,
      text:entry.command.text ?? null };
  }
  return { put, view, get, owner };
}

// Pure projection of ordered, externally bound envelopes. No input mutation.
export function project(owner, events, task, viewer) {
  exact(arguments,4); need(ident(viewer), 'viewer required');
  need(Array.isArray(events), 'events');
  const m = machine(null,owner,verifyDevice);
  for (const e of events) m.put(e.actor,snapshot(e.command));
  return m.view(task, viewer);
}

export function init(dir, project, owner) {
  exact(arguments,3);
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
                          actor TEXT NOT NULL, body TEXT NOT NULL, assignment TEXT);
      CREATE TABLE assignment_anomalies(seq INTEGER PRIMARY KEY, task TEXT NOT NULL,
                          actor TEXT NOT NULL, code TEXT NOT NULL);`);
    db.prepare('INSERT INTO meta VALUES (?,?,?)').run(FORMAT, project, owner);
    db.exec('COMMIT');
  } finally { db.close(); }
}
function withLedger(dir, project, verify, writable, fn) {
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
    const m = machine(project,meta[0].owner,verify);
    let next = 1;
    for (const row of db.prepare('SELECT * FROM events ORDER BY seq').iterate()) {
      const c = JSON.parse(row.body);
      need(row.seq === next++ && c.id === row.id && m.put(row.actor,snapshot(c),row.assignment === null ? null : JSON.parse(row.assignment),true),
        'damaged history');
    }
    const result = fn(m, db);
    db.exec('COMMIT');
    return result;
  } finally { db.close(); } // closing an uncommitted transaction rolls it back
}
// The verifier is trusted host configuration, never command-controlled. Each
// operation builds/replays with the SAME verifier used for the pending append.
export function ledgerFor(projectId,verify) {
  exact(arguments,2); need(ident(projectId) && typeof verify === 'function','bound project and verifier required');
  return Object.freeze({
    project(owner,events,task,viewer) {
      exact(arguments,4); need(ident(viewer),'viewer required'); need(Array.isArray(events),'events');
      const m = machine(projectId,owner,verify);
      for (const e of events) m.put(e.actor,snapshot(e.command),e.assignment ?? null);
      return m.view(task,viewer);
    },
    append(dir,actor,command) {
      exact(arguments,3);
      const c = snapshot(command);
      return withLedger(dir,projectId,verify,true,(m,db) => {
        const fresh = m.put(actor,c);
        if (fresh) db.prepare('INSERT INTO events(id,actor,body) VALUES (?,?,?)')
          .run(c.id,actor,JSON.stringify(c));
        return { protocol:PROTOCOL, id:c.id, inserted:fresh };
      });
    },
    appendAssigned(dir,actor,binding,command) {
      exact(arguments,4); need(ident(actor),'bound seat required');
      need(obj(binding),'authenticated assignment required');
      const b = structuredClone(binding), c = snapshot(command);
      need(obj(c),'command required');
      const result=withLedger(dir,projectId,verify,true,(m,db) => {
        try {
          const fresh = m.put(actor,c,b);
          if (fresh) db.prepare('INSERT INTO events(id,actor,body,assignment) VALUES (?,?,?,?)')
            .run(c.id,actor,JSON.stringify(c),JSON.stringify(b));
          return {protocol:PROTOCOL,id:c.id,inserted:fresh};
        } catch (e) {
          if (e.code !== 'ASSIGNMENT_SCOPE') throw e;
          // No command text, token, signature, or cross-project payload in logs.
          db.prepare('INSERT INTO assignment_anomalies(task,actor,code) VALUES (?,?,?)')
            .run(ident(b.task) ? b.task : 'unknown',actor,'ASSIGNMENT_SCOPE');
          return null; // commit anomaly alone, then fail the caller
        }
      });
      need(result,'assignment scope mismatch or expired');
      return result;
    },
    anomalies(dir,task,viewer) {
      exact(arguments,3); need(ident(task) && ident(viewer),'task and viewer required');
      return withLedger(dir,projectId,verify,false,(m,db) => {
        need(viewer === m.owner,'owner required');
        return db.prepare('SELECT seq,task,actor,code FROM assignment_anomalies WHERE task=? ORDER BY seq').all(task);
      });
    },
    show(dir,task,viewer) {
      exact(arguments,3); need(ident(viewer),'viewer required');
      return withLedger(dir,projectId,verify,false,m=>m.view(task,viewer));
    },
    event(dir,task,id,viewer) {
      exact(arguments,4); need(ident(viewer),'viewer required');
      return withLedger(dir,projectId,verify,false,m=>m.get(task,id,viewer));
    }
  });
}
export function append(dir,project,actor,command) {
  exact(arguments,4); return ledgerFor(project,verifyDevice).append(dir,actor,command);
}
export function show(dir,project,task,viewer) {
  exact(arguments,4); return ledgerFor(project,verifyDevice).show(dir,task,viewer);
}
export function event(dir,project,task,id,viewer) {
  exact(arguments,5); return ledgerFor(project,verifyDevice).event(dir,task,id,viewer);
}

// Node 24 point releases without import.meta.main need a canonical path check.
// Keep this local: the desktop stage copies this file without a CLI helper.
const isMain = import.meta.main ?? (() => {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch { return false; }
})();
if (isMain) {
  try {
    const [op, dir, project, ...rest] = process.argv.slice(2);
    const usage = 'usage: init DIR PROJECT OWNER | append DIR PROJECT ACTOR | ' +
      'show DIR PROJECT TASK VIEWER | get DIR PROJECT TASK EVENT_ID VIEWER';
    const arity = { init: [1, 1], append: [1, 1], show: [2, 2], get: [3, 3] }[op];
    need(arity && dir && project && rest.length >= arity[0] && rest.length <= arity[1], usage);
    let result;
    if (op === 'init') { init(dir, project, rest[0]); result = { protocol:PROTOCOL, initialized: true, project }; }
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
