# Murcott host / CLI protocol 1 (N3)

Target: Node 24, built-in SQLite, Unix. Base: d998cc5a9c75aee5def30d15b1644f84c065394c.
Host wire version 1 (R1 adds fields and routes) is independent of N2 ledger wire
5 / disk 4. No N2 file,
desktop module, global configuration, service manager or dependency manifest is changed.

## Bring up a private local host

From the checkout, in a trusted owner's shell:

```sh
umask 077
scratch=$(mktemp -d /tmp/murcott-n3.XXXXXX)
export MURCOTT_DATA="$scratch/data"
node core/host.mjs init "$MURCOTT_DATA" demo owner
printf 'Re-use in the second shell: MURCOTT_DATA=%s\n' "$MURCOTT_DATA"
node core/host.mjs serve "$MURCOTT_DATA"
```

The last command stays in the foreground. In another **trusted** shell, set
MURCOTT_DATA to that same absolute data directory (do not create another temp
directory), then:

```sh
export MURCOTT_PROJECT=demo MURCOTT_TASK=T
export MURCOTT_SOCKET="…"   # the `socket` that `serve` printed
export MURCOTT_TOKEN="$(cat "$MURCOTT_DATA/host/owner-demo.token")"
murcott() { node core/murcott.mjs "$@"; }
printf '%s\n' '{"kind":"say","id":"source","task":"T","scope":"main","text":"原话：请核对同一份源码。"}' | murcott event
printf '%s\n' '{"kind":"rule","id":"r1","task":"T","ref":"source","prev":0,"rev":1,"void":[],"text":"附可复核的命令输出。"}' | murcott event
printf '%s\n' '{"kind":"dispatch","id":"d1","task":"T","rev":1,"line":"dev","gen":1,"role":"dev","job":"j1","seat":"worker"}' | murcott event
murcott get r1
murcott search 核对
```

This is an explicit owner dispatch, **not** evidence a terminal has received it.
The unpaired rule appears unsigned. If devices are already enrolled, do not
bypass N2: send the exact command with a valid N2 device signature. Stop with
Ctrl-C; dispose of this throwaway root only after both shells are finished.
Use the complete checkout; no npm install. The default for `serve` is MURCOTT_DATA
or `~/Library/Application Support/Murcott`. To add a project, stop this host and
run `init ROOT NEW_PROJECT ITS_OWNER`. Multiple project-scoped owner sessions
are intentionally separate. Existing N2 format-4 project directories are read,
not reinitialized or migrated. A second host or init under the same root fails.

**Opt-in adapter exercise:** `node --test tests/n3-host.test.mjs tests/n3-stream.test.mjs`
runs temporary hosts and explicitly installed in-memory receivers; the AC-11 test
spawns the actual CLI through the private socket, creates a synthetic local Git
commit and posts its HEAD, counter and receipt. For full acceptance run
`node --test`. Tests do not use TCP, a real terminal, another user's identity,
repository history, devices or an external provider. The optional loopback
listener is *not* part of the automated socket fixture.

## Files, authority, delivery

The private root, host and projects directories must belong to this Unix user
with no group/other access. The socket is mode 0600. It is not in
the data directory, whose path may be longer than the about 103 bytes a system allows,
but in `~/.murcott/run`, under a name made from a hash of the data directory. Where the
home path is itself too long it is in `/tmp/murcott-UID`. Both must be 0700 and owned by
this user. Private owner session
files are mode 0600, rotated on start and removed on clean stop. Give seats
only a specific seat environment, not the owner session, raw DB, root, socket
bootstrap privileges or access to the trusted launcher's files. Same-UID
malicious software is not isolated by these permissions. N2 device signatures
protect confirmed actions; they cannot protect a compromised host OS.

`host/lease.sqlite` is the stable exclusive file lock; OS process death releases
it. Never delete the lock to “unlock” a live service. Only a lock holder cleans
the host-owned stale socket; a regular file in its place is an error. Optional
`serve ROOT PORT` additionally binds **127.0.0.1 only**; never publish an
unprotected listener. Tailnet, proxy, HTTPS and phone sessions need separate
setup. No installer, background auto-start or fallback owner. The app launcher
can use a trusted child process and leave the host independent of the window.
For optional login startup the user can configure their own per-user launcher
to invoke this same absolute Node executable, module path and private root;
N3 does not install it or edit existing desktop launch code.

`projects/P/ledger.sqlite` is the N2 source of truth. The host only uses raw
read-only SQLite at startup to discover its bound owner and task IDs; reads
return N2 projections and seat writes never take a trusted actor from JSON.
N2 commits validate/replay the ledger, not a second host ledger. The host
reuses a bounded per-project projection cache and invalidates it on every
accepted write across all tasks and readers. N2 append still replays history;
this is not a new incremental storage engine or an RPS benchmark. No persistent
search-text index or public raw-file route is added. Existing direct N1/2 demo
tools are trusted offline tools, not alternative writers while hosting.

`host/n3.sqlite` format 1 persists delivery/context records, hashed seat
credentials, expiry, sanitized scope denials and, starting in R1, a speech
attribution table (created additively at startup). No ledger migration or
backfill of old anchored replies. Dispatch speech attribution is reserved before
N2 append and applied only to an already committed, visible, exact matching
N2 say (project, task, ID, actor, scope and text digest). No speech body is
duplicated in the host DB. A reservation alone is never an event. Old speakers
cannot borrow a different dispatch's attribution by reusing an event ID. No bearer is sent in the task
markdown or logged by N3. On dispatch handoff the private
`projects/P/packets/DISPATCH_EVENT_ID.md` records the UTF-8 snapshot. Event ID
(rather than task-local job ID) avoids collisions between tasks. It is an
owner-local artifact, not an authorization oracle: seat `packet` always renders
anew against current access and may differ from the archived send. Task summary
`wakes[].bytes` counts **acknowledged bytes of that exact send**, excluding
separate credential environment / HTTP framing; unknown is null, not zero.

## HTTP/1 protocol (Unix socket or optional loopback)

Every route needs `Authorization: Bearer <opaque token>`, including discovery,
SSE, errors and extension routes; headers always identify X-Murcott-Protocol: 1.
JSON results/errors have protocol:1; SSE event data also has protocol:1. Unknown
tokens 401; forbidden/inactive 403; hidden/missing originals 404; conflicts in
delivery 409; missing integration 501; ambiguous handoff 502. N2 validation
errors are non-success, normally 400 without echoing private payload.
Only the service infers actor, role and credential scope. IDs are N2 ASCII IDs
with dot/parent directory segments disallowed.

- GET /v1/projects returns only the authenticated project; /v1/projects/P/tasks
  lists registered tasks for an owner or the one bound task for a seat.
  GET /v1/projects/P/tasks/T returns {task:summary}. `wakes` is scoped.
- POST /v1/projects/P/events takes a raw N2 command (not an actor envelope).
  Owner explicit dispatch/re-dispatch is tier 2, reuse and other signed actions
  retain the N2 tier-3 rules. Seat candidate/receipt/counter/comment require the
  exact live tuple and appendAssigned with host-authenticated project/task/line/
  job/seat. A bounded discussion write via append is only ask/reply to the
  exact anchor; raw unscoped seat append is never exposed. Receipt stops all
  future seat calls, including identical replays (owner can reconcile by ID).
  While the dispatch is live it may also author N2 say with scope main/aside;
  the host binds its actor and exact dispatch. No client tuple/ref can be added
  to say. Speech never changes rulings or receipts, and N2 blind-review filtering
  still applies. A short discussion token may not POST say.
- GET /v1/projects/P/events/ID returns {event:projectedEnvelope} or 404 when
  not present/readable. It does not search for a replacement or consult N4.
  GET /v1/projects/P/search?q=TERM searches N2-redacted snippets by case-folded
  substring (e.g. `核对` or `--report=json`). Optional `scope=T` selects one task.
  Always returns {hits,total,shown,truncated}: total counts all visible matches
  before clipping, shown is hits.length, truncated means total > shown. Up to
  100 hits by descending project event sequence, across the authorized task set.
  Seat cannot choose viewer or read another task. GET .../packet with a live seat token returns {text,context}.
  Discussion reads are limited to its current packet references and that seat's
  direct anchored replies/questions, not the whole room transcript.
- GET .../queues is owner-only: decision (open questions), anomalies (scope
  denials / uncertain sends), retrospective (currently flagged open originals).
  N2 flags done close an open item for these queues/packets, never alter history.
- GET .../stream?after=N returns text/event-stream. id is the original project
  N2 sequence (gaps are normal), data has {protocol,event}. Last-Event-ID wins
  over after. The cursor is exclusive, not an authorization snapshot. Live
  and catch-up pump the current projection and revalidate the credential after
  commits and periodically while idle; backpressure waits for drain and then
  revalidates. A voided/replaced/submitted/expired credential cannot reconnect.
  Already delivered bytes cannot be recalled. Access granted later to an old
  sequence can be retrieved by fresh search/get or replay from an earlier cursor.
- POST /v1/dispatches/ID/deliver is an explicit owner handoff. Body example:

```json
{"project":"demo","task":"T","seat":"worker","packet":{"message":"source","requirements":["R18：保留本人原话"],"acceptance":["AC-11：问题直达本人"],"worktree":"fixture-tree","base":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","checks":["node --test"],"opinion":"我的理解可以被推翻。"}}
```

For a dispatch, ID is the N2 dispatch **event ID**, not job/line. Seat must match
and the dispatch must still be live. For a discussion, ID and packet.message
are the same visible say/reply/ask ID; seat names the **one explicit recipient**,
not an @-parser or a broadcast. Send one explicit request per intended seat for
a deliberate group invitation. Discussion tokens expire after five minutes and
can only author replies/questions to that message. Dispatch tokens are scoped
to their exact tuple and expire on supersession, void or either receipt. Both
types recheck source visibility, including rerendering blind-review packets.
An authenticated wrong project/task/seat/tuple write is denied and a sanitized
anomaly is visible to the owner; anonymous callers do not invent actors in logs.

`packet` format 1: original verbatim → full current rule/revision → literal R/AC
→ role/worktree/base and addressed message → candidate, open counters/questions
→ checks → separately labeled, rebuttable dispatcher's opinion → three retrieval
commands. A development packet follows its own line: the candidate this dispatch
delivered or reuses, then the line's previous candidate under `Previous candidate` with
the counterexamples the owner has not closed (flag done). Text written by a seat is shown as `[id] seat：` with every line
quoted by `> `, so only the host opens a `## ` section; fetch the event for its
exact bytes. No chat dump. The request supplies trusted R/AC/worktree/base/checks/
opinion; original and ruling come from actual visible N2 evidence, not overrides
from the dispatcher. Missing required dispatch original/ruling blocks the send;
unrelated chat, concealed reviewers' reports, hidden items and closed flags are
not copied. Required checks are text, never commands the host executes.

The trusted bootstrap can inject addressed adapters with
`startHost({root,adapters:{deliver}})`. The adapter receives
`{identity:{project,task,actor},seat,ref,bytes:Buffer,env}`. Route only to that
seat, with precisely those bytes; pass MURCOTT_SOCKET, MURCOTT_PROJECT,
MURCOTT_TASK and MURCOTT_TOKEN only to its controlled environment. Return the
exact integer number of bytes positively accepted at that boundary, directly
or as a Promise for the destination ACK. Submit the addressed bytes on invocation
while authority is current: only waiting for the ACK may be asynchronous. Do not
return a queued job, a local estimate or “will try”. No public registration
or generic process-execution adapter. An exception, count mismatch or crash
after claiming the handoff is uncertain; never blindly resend. An error with
`notSent: true` states that nothing left the host: the call answers 503, no
record is kept and the same dispatch may be delivered later. The stable key
is (project, task, kind, event, recipient). An identical confirmed repeat
returns its historical count without a new wake. To reconcile, inspect the
trusted destination/owner queue; a new explicit dispatch or message uses a new
ID. N3 makes no claim that a received packet was read, executed or accepted
as work. Standalone `serve` refuses deliveries until a sink is connected.

`serve` writes the owner's bearer to `host/owner-P.token`, inside the directory
whose socket path every seat knows. [app-v1](app-v1.md) starts the host with
`ownerFiles: false`: it acts as the owner in process and no such file or bearer
exists. Use `serve` only for trusted command-line work.

## Seat CLI and future seams

In the isolated environment handed to exactly one seat, run the executable
`core/murcott.mjs` (name it murcott in that terminal's launcher/PATH only).
No global install. `packet`, `get EVENT_ID`, `search TERM`; `candidate NOTE` reads the
current worktree's Git HEAD (no fetch/checkout); `receipt --done|--blocked`
reads exact evidence text from stdin. For a development dispatch, `--done` is
refused when HEAD is not the delivered candidate, and starts the evidence with
`Uncommitted changes` and the changed paths when the checkout is dirty. `--blocked`
has no such check and needs no candidate, so a stuck seat can always report. `counter TEXT`, `ask TEXT`, `say TEXT`,
`reply ANCHOR TEXT`. For a dispatch, `say` posts main-scope speech attributed
to that dispatch; `reply` remains an anchored reply. Under a short discussion
token, CLI `say` is only an alias for replying to its one anchor. Questions
enter the owner's decision queue directly. Writes have random event IDs unless
MURCOTT_EVENT_ID is supplied for that single call. Do not retry with a fresh ID
to resolve a lost acknowledgement. Raw `event` accepts JSON stdin and `deliver
ID` accepts the above JSON stdin; neither raises the caller's authority.
CLI returns nonzero for missing service/identity and does not start one.

### N4 originals: separate, optional, scoped

Without an injected source provider, valid source calls fail with 501. No
hard dependency on N4 and no filesystem browsing in the host. A live dispatch
token or owner may consult a currently visible, non-redacted N2 anchor in an
authorized task. A short discussion token cannot use these routes, not even
with its own anchor. Authentication, project/task scope and the same current
projection as event reads are checked before delegation and again before
returning an asynchronous result.

- GET /v1/projects/P/originals/ORIGINAL_ID?scope=T&ref=EVENT_ID returns
  {original} for that exact N4 ID. Missing/unreadable is 404, never a nearby
  hit or a fallback to events.
- GET /v1/projects/P/originals?scope=T&ref=EVENT_ID&q=TERM returns
  {hits,total,shown,truncated}, for that same authorized anchor only. The
  source provider must apply its own per-original visibility before matching
  or counting, and preserve literal Chinese and command fragments (R29).
- The trusted bootstrap injects `sourceGet({identity,anchor,assignment,id})`
  and `sourceSearch({identity,anchor,assignment,query,limit})` via the same
  adapters object; `assignment` is absent for owners. `identity` is {project,task,actor,role} from the host; `anchor` is
  {task,ref}; `assignment` for a seat is {job,ref:dispatchEventID}. No bearer.
  A provider must map the anchor to allowed N4 originals, authorize against
  this identity, and never widen to the whole repository or use the caller's
  text as a path. Return null for missing/forbidden get, or the exact original
  record with {id,ref} and provider fields. Return {total,hits} for search,
  with a visible match count before the cap and precisely min(total,limit)
  ranked, distinct records, each with {id,ref}; `ref` is always the same N2
  anchor. The host rejects mismatched IDs, anchors or inconsistent pages.
  These callbacks may return results or Promises; the trusted provider owns
  N4's contents and authorization, not N3's event projection.

Example in the same trusted shell and with an adapter already installed;
`source` is the N2 anchor created above, `origin-1` is an example provider ID:

```sh
murcott original origin-1 source
murcott original-search source '--report=json'
```

Both commands send the existing MURCOTT_TOKEN on the private socket and require
MURCOTT_TASK. Equivalently call the routes above with the Bearer header. No
provider is launched by either command.

Reserved owner-bound adapter routes: POST /v1/projects/P/pending (`pending`),
POST /v1/pending/ID/sign (`sign`), GET /v1/seats (`seats`),
GET /v1/terminals/ID/tail (`tail`), POST /v1/devices/pair (`pair`),
DELETE /v1/devices/ID (`removeDevice`), POST /v1/push/subscribe (`subscribe`),
GET /v1/usage?project=P&task=T (`usage`). All default to 501, not empty success.
An installed adapter receives {identity:{project,actor,role},path,query,body}
without the bearer. It must authorize the resource against that bound project
and owner, validate the action and return its verified result (or a Promise for
it), throwing/rejecting on failure. Never infer identity from payload or resource ID; device signing must
still satisfy N2 before appending a confirmed action. Seat access to these
surfaces is denied even when a handler exists. Desk/Core launch, actual
terminal send/tail, confirmation-device workflows, mobile/push, automatic
mandate scheduling/execution, repository evidence integrations and real usage
meters belong to the parallel/downstream N4–N10 work; none are simulated as
completed features by the production host.
