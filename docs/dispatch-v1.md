# Murcott dispatch v1 (N7)

Base: b3173cb9371a3a85369991132e69d928dc0b5f61. Node 24, Unix, built-ins only.
Adds a trusted N3 delivery adapter; does not replace N2 events or modify N3.
It neither provisions a logged-in account nor starts a provider on installation.

## Wire and authority

Use `createDispatch` from `core/dispatch/dispatch.mjs`. At trusted bootstrap:

```js
const tree = prepareWriter({repo, parent, leaf, branch, base, meta})
const core = hcExecutable({hc, socket: hcSocket, home: hcHome})
const gate = inputGate({exclusiveController: true})
const r = {project, task, ref, seat, owner, line, job, rev, gen, machine: 'local',
  tree, spool, visibleSpool: spool, argv: nativeArgv,
  foreground: osProcessName, foregroundArgv: expectedArgvPrefix,
  path: trustedRuntimePath, timeout: 120}
const d = createDispatch({core, routes: [r], lease: gate.lease})
const host = await startHost({root, adapters: {deliver: d.deliver}})
// Only after N3 accepted the owner's actual N2 dispatch event:
const bound = {project, task, actor: owner}  // from authenticated owner session
await d.handoff(bound, ref, seat, packetSpec, {socket: host.socket, token: ownerToken})
const state = await d.settled(bound, ref, seat)
```

Variables above are trusted configuration, not fields accepted from the seat.
Import workspace helpers from `workspace.mjs`, transports from `hc.mjs`, the gate
from `input.mjs` (all under core/dispatch), and N3's real `startHost`.
One configured route per exact project/task/dispatch-event/seat. Use the event's
actual owner, role, line, job, revision and generation, never a name parsed from chat.
Register all concurrent lines in routes; no global current-job slot. Reassignment
uses a new event, new packet key and fresh writer checkout. N3 owns dispatch and
replay authorization. Missing identity is rejected; discussion wakes aren't N7 jobs.
A trusted bootstrap may pass `d.deliver` to an existing host and call the normal
N3 deliver endpoint. Prefer `d.handoff`: it binds packet worktree/base to route
before posting. N3 doesn't pass the structured packet spec to its callback.
Do not infer a checkout or permission from rendered Markdown.

N3 callback v1 receives exactly its documented shape (identity/seat/ref/bytes/env).
Immediately write the exact bytes to an exclusively created, private seat inbox,
read back and compare. The adjacent assignment.json records v1, machine, repo,
worktree, branch, base, role and full dispatch tuple, never the bearer. Only
then does async startup begin. Read N3 /packet and /events/REF with the minted
seat token before launch and again immediately before typing; N3 rechecks all
subsequent seat writes. This is not an atomic cross-service revocation barrier.
An already submitted paste cannot be recalled. `terminal.run` receives native
argv (absolute executable; no shell line, template, ACP, resume or CLI-global
edits) and the scoped N3 environment at creation. Put only the seat-local command
wrapper first in PATH. No token in the message, packet, argv, error or public state.

Read-only name collision, stale process, lack of positive exclusive-input
evidence, working/approval/unknown status, changed foreground or failed ACK:
never adopt/reuse a terminal, send keys, press through a draft, force, or retry.
Each attempt gets a random name, an ownership label and a stable address; the
address, birth timestamp, foreground identity/prefix and cwd are checked.
A dedicated UI calls gate.holdHuman(scope) **before** draft entry/approval
interaction and releases afterwards; it must not forward keys on conflict.
All input writers must honor that same coordinator. Other frontends must be
observe-only (or use an actual external exclusive-input coordinator). Never set
exclusiveController merely because a shared terminal currently looks idle.
OS foreground proves a program is present, NOT that CLI authentication succeeded.
No OSC idle, no blind send or fabricated idle-time success.

The terminal gets only a single line containing the path of the immutable packet
and an instruction to use murcott for submission/receipt. Acknowledged N3 bytes
count the original packet (not paste bytes); they mean the addressed file was
verified and the short send was positively acknowledged. They do not mean the
program read the file. The N3 historical repeat returns its old count; unknown
handoffs are reconciled, never retried. The on-disk exclusive key also prevents
local restart from blindly adopting a residual terminal. Observed process facts
are volatile; after restart do not invent a recovered turn or receipt.

## Five facts, not a success flag

status/settled/refresh(bound,ref,seat) return machine, assignment, immutable
packet pointer, terminalCreated, cliStarted, delivered, turnEnded, turnOK,
raw waitObservation, attributable turnStatus, receipt, stage, health and fault.
settled waits for the observation started after an ACK; refresh queries current
foreground/liveness. Call refresh on seat-tab update. Missed ACK, timeouts,
unavailable machine, finished terminal or wrong foreground enter exception.
A one-shot terminal is never eligible for another dispatch. On a fresh idle
exclusive terminal send uses if=idle, force=false and wait=false. An explicit
terminal.wait has NO turn input. Require send.started=true, identical send
baseline, same address/ownership, status reason, ended=true, exactly the next
turn, matching refreshed turn/status and still-held custody. Output, old/later
turns, timeout or unknown start do not prove completion. Attributed error/blocked
may end a turn but are not successful. Done without a receipt is 回合结束未回执.

For receipt(binding,ref,seat,eventId,getEvent) the final parameter is a trusted
owner-authenticated GET /v1/projects/P/events/ID returning {event}, never a
client envelope. Only a visible, non-obsolete, seat-authored receipt with the
exact live tuple and DONE/BLOCKED is projected. Its evidence remains in N2;
DONE is still not acceptance. Store/display its bound machine with the event
pointer; never infer that machine from prose. A delayed receipt cannot close
the replacement job. No pseudo-receipt from the terminal.

## Git, candidates and machines

prepareWriter uses local Git's worktree add -b at an exact full commit in a
trusted repository, no fetch, checkout reuse, global hooks, deletion or branch
reset. The parent is canonical, owned and private. Disk quota/volume allocation
is the trusted host's policy: supply its approved parent, never user packet text.
Each writer links the configured canonical metadata directory at .meta. Refuse
tracked .meta, occupied paths/branches and concurrent duplicate writers. A durable
per-linked-worktree exclusive marker lives in its Git admin directory, not the
tracked tree. On ambiguous setup keep the allocation for owner reconciliation;
no automatic pruning/deletion. prepareReview exports regular blobs from the
exact pinned commit into a new read-only snapshot; no .git, mutable writer tree
or metadata link. Symlinks, gitlinks and oversized/unsupported exports fail
closed. This protects the original from accidental writes; Unix mode bits are
not a hostile same-UID sandbox. Provide OS separation for untrusted seat code.

The seat-local bin/murcott uses the existing CLI except for candidate. It reads
actual HEAD, checks tracked, staged, untracked and submodule changes, verifies
the exact managed .meta link and HEAD/branch before and after status, then posts
that SHA, never a second read at send time. Its N2 note includes a v1 N7 line
(machine/commit/dirty/label). Compare current checkout with the original
candidate using d.inspect(bound,ref,seat,commit) **at use time**, not once at
initial handoff. Dirty, even at identical HEAD, means 含未提交内容: never apply a
prior clean check. sameCleanCommit only describes current bytes/HEAD, not
a passing test or approval. Concurrent edits after sampling cannot be ruled out.
Receipt still needs actual command evidence on stdin via N3's original CLI.
A seat may bypass its wrapper under the same UID: consumers must perform the
trusted independent inspection, not trust self-authored notes.

For VPS, set machine to the specifically registered Core machine, giving
terminal.run its on field and address machine/tN thereafter. Configure seat-side
cwd, native binary/argv, bin, PATH and visibleSpool; local spool must be a
positively verified view of that *same* private seat inbox. The scoped socket
must resolve to the correct private N3 endpoint on that machine. Set
sharedMountVerified only after the trusted deployment has verified this, prepared
and exclusively reserved its remote writer checkout and provided input custody.
N7 does not set up mounts, VPNs, login, credentials or remote filesystem access;
without these prerequisites refuse, do not paste a local path. Run Git inspection
on the owning machine. An unreachable remote is not a ready seat.

## Test commands and transport evidence

Run from the full base checkout with Node 24 and Git:

```sh
node --test
node --test tests/n7-dispatch.test.mjs tests/n7-host.test.mjs tests/n7-transport.test.mjs
```

Default suite is offline: disposable Git repositories, fake Core, real N3
host/CLI on test Unix sockets, synthetic Git identity. The N7 transport fixture
places only its socket in an exclusive short directory under realpath('/tmp');
inputs, helper executable and isolated home still live under the test TMPDIR
(including spaces and long paths). It requires no N3 or README changes.
Real Core test normally
skips. A partial opt-in fails. There is **no default socket**. The controller
must supply a fresh disposable Core, with zero live/finished terminals, no
remote machines, no other input clients or credentials, and an absolute hc path.
Never use a normal user's Core. Neither transport starts/stops the service,
kills terminals, deletes branches or launches Claude/Codex. Only the local
synthetic foreground helper runs, acknowledges a test token and cwd, reads the
exact packet, reports OSC idle/working/done and exits itself. Inspect refusal
without retry if anything was sent. Dispose only of the test Core externally.

```sh
# Core protocol mode. Set these absolute paths to YOUR dedicated fixture.
MURCOTT_N7_EXCLUSIVE=fresh-test-core MURCOTT_N7_BINDING=wire \
MURCOTT_N7_SOCKET="$FIXTURE_SOCKET" MURCOTT_N7_HC="$FIXTURE_HC" \
node --test tests/n7-real-core.test.mjs

# Native executable mode; the pinned binary runs exactly "hc connect".
# Use a fresh disposable Core for each run (the fixture terminal finishes but remains listed).
MURCOTT_N7_EXCLUSIVE=fresh-test-core MURCOTT_N7_BINDING=hc \
MURCOTT_N7_SOCKET="$FIXTURE_SOCKET" MURCOTT_N7_HC="$FIXTURE_HC" \
node --test tests/n7-real-core.test.mjs
```

coreSocket speaks the pinned newline JSON-RPC protocol: hello {} before method
calls, explicit owned Unix socket, bounded replies and deadlines. In wire mode
the executable path is checked but **not used to issue RPCs**. In native mode
hcExecutable runs the explicit pinned binary as `hc connect`, with no other
arguments, no shell, and only the nominated `HC_SOCKET` plus isolated home,
runtime directories and PATH. There is no startup or fallback path. On every
call it first probes the exact already-running socket via a read-only wire
hello. It then sends a new JSON-RPC hello (id=1, params={}) over the private
child pipes, checks the same Core identity/generation and socket identity,
then (except for hello itself) sends the requested method as id=2. Nothing
sensitive is put in argv, child environment or error messages. Both parts
share one deadline. On reply, timeout or pipe failure N7 closes the pipes and
terminates only its own hc connect child, not the service or its terminals. The
contract test separately compares server.status Core ID and pid before any
mutation. A socket that is absent, unreachable or mismatched is not an
invitation to try the default Core. Do not use an untrusted executable.

The maintainer verified wire mode on the pinned Core and the pinned binary's
raw connect handshake separately. Only the opt-in hc-mode test exercises the
N7 dispatch through that real binary; a wire pass or fake bridge pass is not
that result. Neither synthetic test establishes real login, provider OSC
behavior, remote mount health or CLI-specific foreground argv.
