# N1: event and room protocol v3

Historical format 2. For the current contract see [N2 protocol v5 / format 4](ledger-v5.md).

Base for this change: 76f172ec4762662297764628e053910833b30be0 (supplied source snapshot).
Successful JSON responses have `protocol:3`. SQLite format remains 2 (same tables and
wire commands). No database migration or automatic identity upgrade. CLI errors go
to stderr, produce no result on stdout and exit nonzero. Node 24, local SQLite only.

**Trust.** The launcher, not a text field or a seat's assertion, binds project and
actor/viewer. An arbitrary process with access to the DB or unrestricted CLI can
impersonate the owner. Give agents only the bound interface. Owner is not a
fallback. A note is authored by the bound viewer; it is not an owner action.

## Writes and references

ledger CLI: `init DIR PROJECT OWNER`, `append DIR PROJECT ACTOR` (single UTF-8 JSON
command on stdin). `init(dir,project,owner)` creates a fresh private directory;
`append(dir,project,actor,cmd)` returns protocol, id and inserted. Exact arity.
Idempotent duplicates match actor and complete command. Every command includes
id, task, kind. References name earlier event ids in the same task. Required
fields below; optional fields in parentheses:

- say: scope (main/aside), text. reply / ask: ref, text.
- rule (owner): prev, rev, void, ref, text. void is "*" or a strictly ascending
  list of **job identifiers**, never dispatch event ids. [] keeps all existing jobs.
- dispatch (owner): rev, line, gen, role, job, seat; review requires target;
  dev optionally declares reuse. Never use another dispatch's event id as a job or
  another job as an event id in the same task. For already stored format-2 rows,
  replay honors historical job keys, without imposing this new admission rule.
- candidate: rev, gen, job, seat, cand, ref, text. A candidate id is unique
  **within its task** unless a later job explicitly re-delivers that candidate.
  Declaring reuse without delivering it does not admit x as a live dev candidate.
- receipt: rev, gen, job, seat, cand, work (DONE/BLOCKED), text.
- counter: cand, ref, text; optional complete rev/gen/job/seat tuple.
- judge (owner): rev, gen, job, seat, cand, receipt, ref, verdict (PASS/FAIL), text.

## Reads

- ledger CLI: `show DIR PROJECT TASK VIEWER`; `get DIR PROJECT TASK EVENT_ID VIEWER`.
- room CLI: `demo DIR`; `brief DIR PROJECT TASK VIEWER`;
  `get DIR PROJECT TASK EVENT_ID VIEWER`; `view DIR PROJECT TASK TERM VIEWER`;
  `note DIR PROJECT TASK TEXT VIEWER`. Pass "" as TERM for no filter.
- JS: show(dir,project,task,viewer), event(dir,project,task,id,viewer),
  project(owner,envelopes,task,viewer), brief(state,viewer),
  search(state,viewer[,query[,limit]]), room(op,...the exact CLI operands).
  search defaults to 25 and requires a positive safe integer if supplied.
  total/shown/truncated count visible matches only; direct lookup is unranked.
  A projected state is not a capability: these in-process helpers assume trusted
  callers and do not authenticate a forged JS object.

All reads reject an omitted/blank viewer or extra arguments. Cross-project reads
and writes fail naming the actual ledger. No similar record is substituted for a
missing/hidden id. The GPUI panel must receive validated project and viewer props
from its host. No default project or owner seat is chosen. The demo launcher passes project
`demo` and viewer `reviewer` explicitly. Optional panel `locale` is `zh-CN`
(default), `zh-TW`, or `en`. Localized UI uses the room row's `kind` and optional
`scope` (null for non-`say` rows) rather than the legacy `label`.

## Visibility and attribution

Commission membership is derived at the event, not retroactively. For each
candidate a seat has independently reviewed, other reviewers' submissions are
locked unless the seat has live review jobs there and they all have receipts.
An entirely replaced/voided seat stays locked; reassigning it does not grandfather
a receipt. Both DONE and BLOCKED are submissions. The owner always has a full
view. Before the peer's commission their unrelated speech stays visible.
A peer's unscoped say/ask/reply after commission has no trustworthy subject,
so it is conservatively hidden from a locked peer, even with a public ref.
Explicit candidate-bound records do not by themselves hide records on unrelated
candidates. Taint follows explicit ref and receipt edges across any number of
events. If an owner rule or judgment quotes tainted material, keep its decision
and public identifiers but strip text/ref/receipt. Quoting that redacted record
does not launder the reference. Filtered objects, not raw commands, feed get,
search, summary and note responses. Hidden data is never used to compute hit totals.

hiddenCount counts distinct wholly hidden + partially redacted records.
redactedCount is the partially redacted subset. Zero is not the same as
"there were findings but they are unavailable". Each returned row includes
cand/job/line (null if no demonstrable binding), revision (in force when written;
0 before first rule), dispatchRevision, predatesRule and dispatchPredatesRule.
A rule/judgment flag uses the record's actual order, not its job's revision.
The latter is shown separately, including a new judgment on a retained old job.
A submitted tuple binds its stated job. A tupleless finding follows that actor's
latest preceding independent commission for the candidate, even if replaced.
A noncommissioned counter follows candidate liveness (delivered dev candidate
or targeted by a live review), not the liveness of an inferred development job.

The headline candidate comes from the latest live dev line. counterexamples,
reviewerCounterexamples and otherCounterexamples concern only that candidate's
nonobsolete findings. obsoleteCurrentCounterexamples preserves its stale ones.
byOtherCandidate retains other candidates' visible findings grouped by candidate
and by source, with per-record obsolete flags. A live review with no live headline
is still represented there. previousFailure identifies the failed candidate and
job; reviewReceipts also retains visible historical independent receipts.
Lines expose their own dispatch revision even before a report arrives.

## Verification / scope

From the isolated project root on Node 24 run `node --test` with a
POSIX shell available. No package install, git history, network or live database
is required. The README check runs the exact fenced commands in a fresh temp
area; its nested full test run skips only the already-running README check.
The shell block uses an explicit template rooted in TMPDIR (or /tmp) and an
exit trap; M asserts cleanup on success and on a forced failure after SQLite
creation. It does not discover the ledger by scanning any system directory.
For the GUI only the actual panel call path is exercised with a host adapter;
native Herdr rendering and system identity plumbing require the real host.

Original 26 test blocks retained (8 ledger, 11 lines, 7 integration):
- Ledger 1–6: explicitly bind the owner; dispatch event ids differ from jobs.
  J still checks project mismatch on reads and writes; K constructs the supplied
  legacy schema and row locally rather than importing an old git revision.
- Lines A–D, F2/F3/G/H and line constraints: explicit test-fixture viewer and
  distinct event ids, original state/obsolete/role assertions retained.
  E no longer grants an undefined viewer owner rights. F1's still-live review
  finding moves to the other-candidate group when no dev candidate is current.
- Integration truncation/stale judgment/long context/direct lookup: explicit viewers.
  Re-dispatch without a new candidate preserves x in the other-candidate group.
  Dropped-response reconciliation checks exactly the original evidence fields
  (attribution is additive). M now executes the README shell block itself,
  exercises the explicit reviewer example and verifies the wrong-project rejection.
- tests/n1-regression.test.mjs: P1-1 through P1-4 (both whole-brief histories),
  P2-1 through P2-5, omitted/empty/extra read arguments and the search boundary
  matrix; includes same-seat parallel jobs and the panel's actual argument order.

This patch operates on the N1 snapshot only. It does not add native CLI launch,
network transports, wall-clock timestamps to historical records, commit/worktree
dirty-state probing, or claim production host integration.
