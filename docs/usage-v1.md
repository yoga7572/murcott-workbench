# Murcott usage adapter v1 (N6, R50 / AC-24)

Target base: 4108acdfe0af994990dd4d7cbe8e78f6a0c501e3 (dot/usage-meter).
Read-only projection for the existing murcott host. No CLI registration, ledger
migration, N3/host edit, network access, disk scan, environment lookup, quota
check, charge or estimate. v1 is a report version, not the ledger version.

## Trusted input and route

Import createUsageAdapter from core/usage/index.mjs. Its argument is a
synchronous lookup of **explicitly supplied** project bundles, not a path or
account locator. It returns a callable with the N3 shape
{identity:{project,actor,role},path,query,body}. Mount only GET /usage; inside
the handler path is exactly /usage. Query and body must be absent, null or
empty plain objects. The host authenticates the caller, binds their actor and
role to the selected project, and passes identity separately from request
data. Neither query/body nor archive text may supply it. There is no anonymous
or seat view. Missing identity, non-owner role, missing/wrong project, or
actor not equal to the bundle owner: FORBIDDEN. Wrong path: NOT_FOUND.
Nonempty operands: BAD_REQUEST. Invalid/mixed-project archive: TypeError
("invalid usage archive"), no partial report. Do not serve loader exceptions
or raw input as HTTP messages.

Complete wiring example (illustrative N3 route; no change to host required
by this patch). The staged clip is supplied as a string, not a path:

~~~js
import {createUsageAdapter} from './core/usage/index.mjs';

export function makeUsageRoute(redactedClaudeJSONL) {
  const project = 'p1';
  const archives = new Map([[project,{
    project, owner:'alice',
    dispatches:[{project,task:'T',seat:'writer',dispatch:'D1',cli:'claude',
      cwd:'/work/T',startMs:100,endMs:200}],
    sources:[{project,cli:'claude',session:'s1',cwd:'/work/T',
      jsonl:redactedClaudeJSONL,marks:[{line:1,atMs:150}]}]
  }]]);
  const usage = createUsageAdapter(p=>archives.get(p));
  return function getUsage(trustedIdentity,{path,query,body}) {
    try { return {status:200,body:usage({identity:trustedIdentity,path,query,body})}; }
    catch (e) {
      const status = ({FORBIDDEN:403,NOT_FOUND:404,BAD_REQUEST:400})[e.code] ?? 500;
      return {status,body:{error:status === 500 ? 'usage unavailable' : e.code}};
    }
  };
}

// Executable example with an explicit synthetic clip:
const get = makeUsageRoute('{"type":"assistant","message":{"usage":{"input_tokens":2}}}');
const reply = get({project:'p1',actor:'alice',role:'owner'},{path:'/usage',query:{},body:null});
if (reply.status !== 200 || reply.body.rows[0].dispatch !== 'D1') throw Error('bad route');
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
isolation and a staged, temporary-directory call through the exported API.
