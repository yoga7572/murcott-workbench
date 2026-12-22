# Murcott usage adapter v1 (N6, R50 / AC-24)

N6 R1 base: 8ca6784 (original N6 patch applied).
Read-only projection for the existing murcott host. No CLI registration, ledger
migration, N3/host edit, network access, disk scan, environment lookup, quota
check, charge or estimate. v1 is a report version, not the ledger version.

## Trusted input and route

Import createUsageAdapter from core/usage/index.mjs. Its argument is a
synchronous lookup of **explicitly supplied** project bundles, not a path or
account locator. It returns a callable with the N3 shape {identity:{project,actor,role},path,query,body}. The integrated
N3 HTTP route is GET /v1/usage?project=P&task=T. The adapter receives
path ['v1','usage'], query as a plain object, and body null or undefined.
Query may be empty; project and task are optional nonempty string identifiers.
The project query asserts the project already bound to the caller; it never
selects a project to load. The adapter retains the standalone string path
'/usage' with its original empty operands; it is not the N3 HTTP route.

The host authenticates the caller, binds their actor and role to the selected
project, and passes identity separately from request data. Neither query/body
nor archive text may supply it. Missing identity, non-owner role, a mismatched
project assertion, missing/wrong project bundle, or an actor different from
the bundle owner: FORBIDDEN. Wrong adapter path: NOT_FOUND. Unknown query
keys, invalid identifiers or a non-null N3 body: BAD_REQUEST. An invalid or
mixed-project archive throws TypeError ("invalid usage archive"), with no
partial report. These are adapter errors, not HTTP status promises; N3 handles
them and must not serve loader exceptions or raw input to the client.

N3 registration and call example (no host edits or imports in N6). Supply
redactedClaudeJSONL as a string from the explicitly staged archive:

~~~js
import {createUsageAdapter} from './core/usage/index.mjs';

export function usageAdapters(redactedClaudeJSONL) {
  const project = 'p';
  const archives = new Map([[project,{
    project, owner:'owner',
    dispatches:[{project,task:'T',seat:'writer',dispatch:'D1',cli:'claude',
      cwd:'/work/T',startMs:100,endMs:200}],
    sources:[{project,cli:'claude',session:'s1',cwd:'/work/T',
      jsonl:redactedClaudeJSONL,marks:[{line:1,atMs:150}]}]
  }]]);
  return {usage:createUsageAdapter(p=>archives.get(p))};
}

// Supply the return value as the existing N3 adapters option.
// Equivalent adapter invocation for GET /v1/usage?project=p&task=T:
const adapters = usageAdapters('{"type":"assistant","message":{"usage":{"output_tokens":2005}}}');
const trustedIdentity = {project:'p',actor:'owner',role:'owner'};
const response = {result:adapters.usage({identity:trustedIdentity,
  path:['v1','usage'],query:{project:'p',task:'T'},body:null})};
if (response.result.rows[0].usage.output !== 2005) throw Error('bad route');
~~~

Project bundles and rows carry a mandatory project tag; mixing tags refuses
the whole read. The loader must bind archives to a project by provenance,
not trust project names supplied by an HTTP client. A dispatch is a unique
project-wide **dispatch instance** (use a distinct key on reassignment),
with task, seat and cli = claude | codex | external. CLI dispatches require
a canonical absolute POSIX cwd and safe nonnegative integer [startMs,endMs),
start < end. A dispatch may pin session. An external dispatch needs neither
a session nor a time window; it never absorbs a CLI observation.

Each source has cli = claude | codex, a synthetic/stable session, cwd (an
observed fixed cwd for the clip, or null), and newline-delimited JSON text in
archive order. One stream per (cli,session) per project; refuse duplicates
instead of concatenating overlapping slices. Supply nonrepeated original
lines; assemble only records belonging to this project and session. If a
session changes directory, do not assert a fixed directory for an unverified
span. Use null if it cannot be established. In that case an optional marks[].cwd
can supply the observed exact cwd for a single request, never for a cumulative
span. Marks must not contradict a fixed source cwd. No basename, prefix, case fold,
symlink or filesystem resolution. Optional marks refer to 1-based physical
nonblank line numbers, no duplicates. atMs and elapsedMs are optional
nonnegative safe integer milliseconds or null. Only supply elapsedMs if the
archive measures this **request**, not dispatch lifetime or time between
unrelated messages. atMs is trusted extracted timing; absent means use an
explicit UTC ISO record timestamp if valid; explicit null means unknown.
All times must use one time base; tests use synthetic relative milliseconds.
A snippet does not gain a fabricated timestamp, actor, duration or model.

## What is counted

Fields in order: input, output, cacheRead, cacheWrite, reasoningOutput, total,
and a separate elapsedMs. Missing is null (display "未知"); a recorded 0 is 0.
Negative, fractional, unsafe and nonnumeric counters are not coerced. A sum
outside JS safe integer range refuses the report rather than rounding.

- Claude: assistant/message.usage input_tokens, output_tokens,
  cache_read_input_tokens, cache_creation_input_tokens. No inferred total.
  message.model, if present on the same assistant record, is an observed model
  string, not proof of provider billing. Same message.id with identical usage
  is counted once; conflicting usage versions quarantine that request. Without
  an ID, equal per-request vectors are not evidence that the requests match.
- Codex: event_msg/token_count at payload.info. last_token_usage is per request;
  total_token_usage is a cumulative checkpoint, **not another request**.
  input_tokens includes cached_input_tokens; output_tokens already includes
  reasoning_output_tokens. Do not add those components again. No Codex cache
  write or actual model is evidenced by the supplied format. Input semantics
  differ by CLI: grouping input adds the reported counters, not normalized
  billable or noncached tokens.
- Identical cumulative checkpoints contribute nothing twice, even if both
  repeat last. Without a prior checkpoint count only a supplied last; a
  total-only first snapshot is baseline-only. For comparable later totals,
  positive component differences with no last are one cumulative-delta span,
  not a reconstructed request. With last, count that request and only a
  positive measured excess (delta minus last) as a cumulative-remainder
  span. Unknown components stay unknown. When only last is present, count the
  supplied request, never difference across it: the next checkpoint is just
  a reanchor. Incomparable unchanged partial snapshots are indeterminate.
  Regressing/contradictory comparable counters quarantine that session's
  subsequent token counts rather than guessing a reset. Older known-timestamp
  Codex records are skipped. Use a distinct session for an actual new stream.

## Assignment and response

Match cli, exact known cwd, optional session binding and the recorded time.
A point belongs at start but not end. A span uses the whole closed evidence
interval [previous,current]; precisely one dispatch must cover it and no
competitor may intersect it. Never choose the nearest dispatch. A record
without evidence or with overlapping candidates stays in unassigned with
reason, source/line and the observed numbers, never converted to zero.
Reasons: missing-cwd, missing-time, no-match, overlap, crosses-window.

Response: {version:1,project,rows,unassigned,skipped,counts,notices,tasks}.
Each evidence row contains cli, session, line, cwd, fromMs, atMs, basis,
usage (six numeric fields or null), elapsedMs and model. Matched rows add
task/seat/dispatch. An unmatched row adds reason instead. The pair (line,basis)
distinguishes residual from last on the same source line. Rows preserve
source/line order. Notices contain cli/session/line/reason only; never echo
a transcript or malformed line. counts maps reason to frequency (absent = 0).
skipped counts rejected nonblank records including unknown-record, bad-json,
invalid-usage, indeterminate-snapshot, out-of-order, reanchor,
counter-discontinuity and conflicting-request; duplicates and baseline-only have
separate counts. Unassigned recognized observations are not skipped records.

A task query returns only that task's matched rows and summaries. Attribution
always runs over **all** project dispatches first; a different task's competing
dispatch still makes a row unassigned. A task view never sends unassigned
records or project-wide diagnostics: unassigned and notices are empty arrays,
counts is {}, and skipped is 0 (redacted, not evidence that nothing was
skipped). possiblyUnassigned can flag ambiguity affecting the selected task
without exposing competing task or raw observation details. A well-formed
task not present in the project returns empty rows and tasks. Omit task for
the full owner-project report, including unassigned evidence and diagnostics.

tasks[].seats[].runs[] nest all declared dispatches, even those with no
observed records. Each level has dispatches, unobservedDispatches, requests
(observed request rows only), spans, possiblyUnassigned (uncertain rows, once
per affected group), fields, models (distinct observed names) and model (one
known name only when the group is unambiguous). Each fields entry has:

- observed: sum of known **assigned** values, or null if none;
- missing: assigned observations lacking that field plus dispatches with
  no assigned observations (including external). This is not a token count;
- value: that observed sum only when missing and possiblyUnassigned are both
  zero; otherwise null. Even a known value covers supplied observations only,
  not an entire unprovided transcript. Never infer an external seat's usage
  from another seat or from its budget. Duration sums measured request time,
  not wall-clock makespan. No totals are a provider invoice.

## Offline acceptance

Run Node 24 **node --test** from the complete tree. Focused run:
node --test tests/n6-usage.test.mjs tests/n6-route.test.mjs.
The two one-line files under tests/n6-fixtures are the supplied, content-free
samples. Association metadata and all other lines in tests are synthetic.
AC-24: Codex 21218 input / 251 output / 9472 cache read / unknown write;
Claude 2 / 2005 / 112669 / 33975; the external dispatch is present with
unknown counters, actual model and duration. Tests cover repeated cumulative
snapshots, missing fields, overlap, cross-window deltas, project/actor
isolation, a staged temporary-directory call through the exported API, and
the observed N3 adapter call shapes (unfiltered and task-scoped). The N6 tests
simulate calls to the adapter, not N3's real socket.
