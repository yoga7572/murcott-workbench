# Murcott plugin / automatic execution protocol 1 (N8)

Baseline b3173cb9371a3a85369991132e69d928dc0b5f61. Node 24, built-in modules.
N3 wire 1; N2 wire 5 / store 4 unchanged. No new owner credential, signer,
global setting, browser control, account connection, remote command or listening port.

## Bind the service, not a client-supplied identity

One N3 host is the exclusive ledger writer. Its trusted composition root builds
one service({project,identity,ledgerDir,stateDir,plan,start,usageKnown}) for each
project, with its bound owner, canonical private ledger and separate 0700 state
directory. Never give those handles, files or bootstrap APIs to seats. Bind plan
to host.call(routineName,'routine','plan',body). Bind start to a map containing
only implemented, confined, hard-capped operations (see below). No fallback.
Use pluginEngine(store,services,{adapters,clock}) in place of engine(store,...)
in the embedding host. It calls the original engine, substitutes only the bound
N2 project's API, and augments the owner's N3 queues. N3 auth, assigned writes,
cache invalidation and redaction still apply. Missing identity fails closed.

The supplied N3 startHost({root,adapters}) accepts seatAdapters directly for
deliver/seats but has **no** after-append/engine-factory option. Stock serve
does not silently enable N8. The additive embedding entry point above needs
the trusted host's store; do not tail SSE, edit existing N3 files, poll owner
history or infer a fresh notification from a read. A duplicate append returns
inserted:false. A fresh commit and the private N8 observation are not one
SQLite transaction: a crash between them can MISS a wake. Never backfill by
executing history. Owner reconciles and explicitly re-authorizes fresh work.

Only newly observed, owner-authored, N2-verified signed mandates are registered.
An unsigned record with active:true cannot grant anything. Signatures are
verified by ledgerFor(project,verifyDevice) on fresh replay; plugins neither
supply verified flags nor sign. Commit time observed by the service starts
the wall-time budget. Restart preserves it; no retroactive enrollment.
Candidate or exactly DONE receipt must follow the mandate in its task and
still identify the active source job/seat/gen/rev/candidate on a signed line.
BLOCKED, changed revisions, unrelated lines and stale jobs do not trigger.
The mandate's seats restrict actors who may be DISPATCHED; the delivering
author is checked against its source job, not assumed to be the reviewer.

Each unique (project,mandate,event) gets one durable claim. Proposals have no
authority. After waiting for the plugin and again at launch, reload the current
verified ledger, check absolute UTC-ms expiry (exclusive), time/round/unit
budget, signed action/seat/lines, known stop condition and live candidate.
Accepted stop grammar in v1 is exactly failures=N (1..999 consecutive failed
outcomes). Other signed prose remains an audit record and stops as POLICY;
it is not evaluated as code or guessed. Canonical stop reasons: REVOKED,
EXPIRED, TIME, ROUNDS, UNITS, FAILURES, POLICY, METER, UNCERTAIN.

Hard allowlist: dispatch-review, run-check, advance-task. Everything else,
including rule, judge/accept, mandate, grant, push, merge, publish, pay and
extra proposal fields, is rejected. Reviews cannot be assigned to their author
or the owner. dispatchReview produces an actual N2 review dispatch for the
exact candidate; the bound handOff starts only in the signed lane for that
candidate. run-check selects a prebound local verifier for that immutable
candidate. advance-task advances only the addressed task/line (no implicit
approval or changing task). A missing safe adapter means no action. Never bind
an arbitrary shell, file path, URL, web driver, external transport or work queue
to these functions. Routes in configuration are recommendations, not grants.

start[kind] receives {project,task,origin:'automatic',mandate,event,candidate,
sourceLine,line,seat,caps:{rounds,units,deadline},signal,admit}. It must
synchronously admit and start the exact addressed local operation, enforcing
caps *at the resource boundary*, or not start. Never defer launch across an
await. Recheck admit() immediately at each physical start. Only outcome/ACK
may resolve later. Trusted Core reports rounds, service clock supplies time,
session records report units; an adapter unable to cap or meter supported
resources must stay disconnected. usageKnown(seat) is a host capability,
not a plugin claim. For a genuinely unmetered seat only, caps.units and
receipt units are null; zero measured units is different. A successful start
returns/reconciles {rounds,units,outcome:'done'|'failed'|'blocked',evidence}
for that action, not cumulative provider charges or a plugin estimate.
Expiry/revoke during planning prevents all starts; already-admitted work
gets an abort signal, which cannot undo spent work. The single writer lease
and serial per-mandate completion prevent concurrent last-round spending.
A lost ACK/invalid meter/uncertain restart stops rather than trying again.

report(boundOwner,mandate) produces durable origin, project/task/mandate,
reason, elapsedMs, measured rounds, known units and unmetered count. runs
list event, candidate, proposal/seat/line on a claim, result, evidence and
spend; null means not observed. unaccounted flags missing execution data.
pending-owner records appear in the owner's decision queue; they are not
acceptance or a reason to block other jobs. With nothing eligible the runner
is idle; no heartbeat creates work. The N8 journal is local operational
evidence, not a new signature or a tamper-proof second ledger. An N2 review
dispatch remains attributed to its trusted writer; use its deterministic event
ID and the N8 evidence/mandate link to identify the automatic origin.

## Extensions and configuration

settings({project,identity,projectRoot,builtin,user}) applies built-in defaults,
user defaults, then PROJECT/meta-harness/n8.json, by section/key (not recursive
merging of nested authorization). Sections: seats, routes, templates, checks,
reviews, mandates, notifications, plugins. Read-only private snapshots; no
project writes to user/global state. Example:
{"seats":{"qa":"my-seat"},"routes":{"review":{"seat":"qa","reason":"independent"}},
"templates":{"review":"List counterexamples first."}}. Trusted bootstrap maps
registered names to vetted capabilities. A settings entry is not permission.

plugins({project,identity,roots,projectRoot,approved,exception,nativeSandbox})
loads NAME/plugin.json at the selected built-in, user or exact project
meta-harness/plugins root. Load precedence explicitly in that order for
overrides. Manifest: {version:1,kind,name,executable,permissions:[]}. V1 grants
no ambient permissions. Project installs need affirmative owner confirmation
for (project,owner,name,digest of manifest and executable); a replacement
image needs a new approval. Host pins immutable bytes at install. Configure
exception: service.recordFault. Sanitized exceptions contain project, plugin
and code only, never stdout/stderr, token, packet, env or child exception text.

Each call is an independent executable with newline-delimited UTF-8 JSON,
one frame in, one out. Request: {version:1,product:"Murcott",project,kind,op,body}.
Response: {version:1,result}. Unknown op, missing/extra fields, oversize, wrong
kind, non-UTF-8, extra lines, timeout or crash fails that call. No shell or
inherited app environment; stderr discarded. Names/IDs below are pointers,
not caller identities, paths, signatures or proofs of delivery.

* seat.dispatch: {seat,ref,packet,template} -> {acceptedBytes,candidate}.
  ACK the exact UTF-8 byte count of packet; candidate is an ID or null.
  seatAdapters is the addressed N3 seam. bindN3Seat(getEngine,localCheck)
  revalidates the actual seat token/tuple before candidate/receipt; only the
  host retains env. A reviewer may report its target, not submit a new build.
* handoff.export/import: {assignment,artifact} -> {artifact}; manualChannel
  binds that exact returned handle to the host-side export/import below.
  The plugin cannot select another assignment, tree or path.
* source.get: {ref} -> {original:ID|null}; pointer only. A trusted scoped N4
  provider still controls original visibility and any retrieval. Not fs.read.
* confirm.prepare: {ref} -> {pending:ID}; NOT a signature or an approval.
  Device signing, if available, remains an explicit independent owner action.
* notify.notice: {ref} -> {seen:true}; local notification ACK, not proof of an
  external send, and cannot launch work.
* routine.plan: {mandate,event,candidate,line,actions,seats,lines} ->
  {kind,seat,line} or {decision:"owner-required"}. No arbitrary payload.

Portable executable profile: a self-contained .wasm with only env.memory
(imported 32 pages, max 32); exported run(inputByteCount)->outputByteCount,
request at byte 0, response at 1 MiB. A fixed isolated Node child instantiates
it with no WASI, filesystem, clock, process or network calls. The shipped
exact built-in manual program also runs as a fixed child. For other native
languages/images the default is DENY unless the trusted bootstrap supplies
nativeSandbox({image,hash,project,kind,env,stdio}) returning a ChildProcess.
That broker must isolate the entire process tree with OS-enforced no network,
no host files, credentials or other plugins, private cwd, resource limits and
kill-on-close. cwd/env/Node permission flags alone are NOT a native sandbox.
No untrusted executable is run directly from a mutable project path.

## Manual package 1 and receipt boundary

Construct manual with owner-bound lookup, canonical 0700 privateRoot, pinned
absolute Git executable, scoped candidate/receipt sinks and (optional)
isolated local verifier. Export embeds spec.md, src/, tests/, counterexamples.md,
manifest.json, RETURN.md; recipient needs no local path or login. The returned
directory is for the owner's UI only. Private export seal binds the assignment,
base, requested model, source bytes, tests and check IDs. Transfer is manual.

Prepare a disposable, exclusively owned standalone Git checkout at
trees/ASSIGNMENT with that exact HEAD. Use plain git init with an empty or
stock sample-only template and normal Git commit to prepare the synthetic base.
Never target the product repository. Before spawning Git or writing any
returned bytes, the service rejects live/custom hooks (including non-executable
non-sample entries), hook path overrides, local filters or includes, any
attributes files in the worktree (including ignored paths) or .git/info,
file/symlink/object sharing, alternate stores, linked .git repositories,
submodules, pending Git operations and non-private metadata. Local Git config
is restricted to git-init metadata; it is not loaded to decide what to allow.
The pinned Git executable sees only the private HOME/XDG and no system config
or attributes. Import uses ordinary git add and git commit with no hook or
verification bypass. If a checkout has required hooks or filters, import
refuses it rather than running or disabling them. Use a separate safe
checkout and the separately bound local checks; do not edit an existing
repo's hooks to make this path accept it. Put the reviewed return file at
inbox/ASSIGNMENT.patch. One v1 text patch: {version:1,project,assignment,base,
edits:[{path,before,after}]}; before is lowercase SHA-256, after is complete
UTF-8 replacement text. Only exported regular text sources may be replaced;
no links, dot-paths, additions, renames, mode changes, arbitrary Git patches
or archives. Senders cannot supply shell commands or claim a verified model.
Import checks binding/clean tree/head/digests, commits with the assignment
and requested model, and emits external-seat candidate / actualModel:unknown.
The private import claim prevents re-execution after partial I/O. Reconcile
an interrupted checkout; do not remove claims or automatically try again.

Only the assigned check IDs map to bound local verifiers. Each must actually
run in isolation against that candidate, returning {candidate,check,outcome,
evidence}; no check or mismatched evidence => NO receipt. Recheck dispatch
and clean candidate before DONE or BLOCKED. A receipt is not acceptance.
Git and receipts are local; no fetch/push/merge/publish, no sending files.

## Acceptance

Run node --test on Node 24 with the full baseline, local Git and a private temp
directory. tests/n8-service.test.mjs exercises real signed v5 temp ledgers,
N3 engine writes, revocation/expiry before launch and simultaneous budget
claims. tests/n8-host.test.mjs drives all six child protocols, confirmation,
crash/timeout, project isolation and the N3 Unix-socket delivery fixture.
tests/n8-manual.test.mjs builds disposable Git repos and verifies actual
commit parent, refusal before mutation (including an executable hook whose
marker must remain absent), and local-check evidence. tests/n8-tmpdir.test.mjs
runs the three suites again with a long space-containing TMPDIR; the N3
fixture has a home of its own, and in it a short Unix socket directory, independent of TMPDIR. The native
fixture verifies the launcher supplied exactly env:{}; the child accepts
only Darwin's optional runtime-added numeric __CF_USER_TEXT_ENCODING, not
an arbitrary inherited key, token or host field. No production device, account,
real worktree, web service, terminal agent, external model or charge is needed.
