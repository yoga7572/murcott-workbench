# N2 ledger and room protocol v4 (SQLite format 3)

Historical candidate. See [protocol v5 / format 4](ledger-v5.md) for the current contract.

Base: 5037509eb47036ab128f9557d02bff774a8113ae. Supersedes
[the v3 event and room contract](ledger-v3.md). Public JSON uses protocol:4;
both SQLite version markers must be 3. Older, newer or corrupt stores fail
closed. No migration or key recovery by editing metadata. Use a fresh test
directory. Explicit reviewed migration of a real store is a separate operation.

## Authority, signatures, and ordered replay

The authenticated launcher supplies project and actor/viewer, never the command.
Explicit viewer and all previous exact JS/CLI arities remain mandatory.
Never give a seat raw DB access, unrestricted CLI, a verifier callback, owner
credentials, or a write entry point meant for trusted reconciliation.
This is a local defensive ledger, not OS isolation: seats and the owner under
one macOS account are not sandboxed from each other by this feature. A device
helps prevent accidental/injected seat impersonation; it does not defeat local
malware, compromised launchers, rollback, or deletion of an entire database.

- Tier 1: evidence (say, reply, ask, comment, ordinary candidate/receipt/counter);
  N1 seat/tuple rules apply. Flag is owner-only review housekeeping.
- Tier 2: dispatch and replacement with no reuse, authenticated owner and
  explicit UI gesture at the host. No device proof. A text message is never a dispatch.
- Tier 3: rule (including corrections), judge, dispatch with reuse, mandate,
  revoke, grant, ungrant, device add/remove. Only owner. All other kinds reject
  a sig field. A valid signature can never elevate a seat to owner.
- With zero historical devices, ordinary tier-3 events accept omitted/null sig
  (normalized to null on write) and the projected record says unsigned:true.
  Room rows label them 未经确认装置签署. A supplied but invalid proof is NOT an
  unsigned fallback. Signed tier-3 facts say unsigned:false; other kinds use
  null (not applicable). Never treat an unsigned mandate as device-confirmed
  automation permission. The room API exposes unsigned even where a native UI
  renders labels itself; that UI must display the warning, not infer assurance.
- Device state belongs to the project, not an individual task. First enrollment
  requires the authenticated owner **and** proof from the proposed key. This
  proves possession, not hardware attestation or independent owner identity.
  Bootstrap depends on securely authenticating the owner's setup session.
  Subsequent additions/removals require an already-active signer, using the
  pre-event registry. IDs and key bytes cannot be recycled even after removal.
  Last-device removal is refused; enroll another device first. Losing all
  remaining devices needs an explicit offline recovery decision, never a quiet
  downgrade. No recovery path or migration is implemented here.
- Project/task/id/owner/actor and signer are bound in the digest. Signatures are
  verified against the registry **at that event**, not today's device list.
  Replay source must be the complete ordered project log, not the current task's
  visible history: another task may have enrolled/retired devices. On SQLite,
  append checks history plus the pending event inside one write transaction;
  reads replay under a read transaction. A duplicate of an admitted event compares
  the full normalized command (including proof) and actor, before considering
  newly changed authorization state. Identical retries do nothing, conflicting
  reuse fails. Replaying two physical rows with the same id is corruption.
  Neither an arbitrary in-process array nor a filtered view proves completeness.

### Signing wire contract (1)

sig is null or exactly {device,value}. Device and other IDs use v3 identifier
syntax; id must be a non-secret pointer. publicKey is raw 32-byte Ed25519 x,
value is a 64-byte Ed25519 signature; both use canonical unpadded base64url.
No private key appears in a command. To sign, omit only the top-level sig from
the otherwise complete validated command. Recursively preserve array order
and replace each JSON object by an array of [name,value] in JavaScript default
UTF-16 name order. Serialize with compact JSON.stringify, in UTF-8, without
adding a newline or normalizing Unicode. The outer array is:

    ["herder.ledger.action",4,project,owner,actor,device,ordered(commandWithoutSig)]

Compute SHA-256; sign those **32 raw bytes**, not a hex string. The shipped
adapter calls Node crypto.verify(null,digest,Ed25519PublicKey,signature).
signingDigest(project,owner,actor,command,device) is the public codec.
ledgerFor(project,verify) takes a trusted synchronous (publicKey,digest,signature)
callback; success is exactly true. Exceptions, false, promises and other values
reject. Use verifyDevice for the shipped Node adapter. A custom adapter is not
authorized by a field in a command. This format does NOT claim to implement
WebAuthn, Touch ID attestation, authenticator origin/RP checks, expiring
one-minute challenges, or credential transport. N3/N10 must implement the
ceremony and version a richer proof format if needed. No clock calls in replay.

## Event formats (seven additions)

All retain id, task, kind. Unknown fields are errors; ref is an earlier event id
in the same task. ASCII identifier fields follow v3; number fields below are
positive safe integers. No automatic command is issued by any of these events.

| Kind | Role and fields besides id/task/kind (+sig for tier 3) | Transition / projection |
| --- | --- | --- |
| comment | Bound participant: ref, repo (repository ID), commit (full lowercase 40/64 hex), path (relative slash path, no empty/dot/parent components, colon, backslash, controls), lineNo (1-based), text; optional complete rev/gen/job/seat | Adds an attributed line comment. Tuple must be the author's live, unreceipted assignment; absence represents discussion, not a credential. |
| mandate | Owner: ref (task anchor), actions, lines, seats, maxSeconds, maxRounds, maxUnits, stop (nonempty human-readable condition) | Append active mandate; scope is this project/task, named lines, allowed actions and seats. All three budget caps required. No shell, endpoint, or runnable policy. |
| revoke | Owner: ref = active mandate event | Mark mandate inactive. Unknown, expired/revoked, and wrong-kind targets fail. |
| device | Owner: op=add/remove, deviceId, publicKey only on add | Project registry transition above. No secret or ability to act is exposed to a seat. |
| flag | Owner: ref = any earlier item, status=open/done | Open, clear pending by marking done, or reopen. Repeated transitions with a different id fail. Reminders/wiki are downstream. |
| grant | Owner: ref = original, grantee = non-owner viewer | Record affirmative read permission; does not override blind review. |
| ungrant | Owner: same reference fields | Record denial, including removal of inherited v3 access; repeated identical state with a new id fails. |

actions, seats and lines are sorted, unique, nonempty lists. Allowlists:
advance-task, dispatch-review, run-check. No rule/judge/mandate/grant, external
action or arbitrary executable can occur as a mandate action. N8 must still
enforce exclusion and budgets at execution time; this package never executes.
maxUnits is a positive abstract usage-unit cap; downstream must agree on units,
refuse if the meter is unavailable, and refuse an unsigned mandate for automatic
execution. A revoke can only refer to a mandate of this same project and task.

n2 contains comments (visible event ids), mandates (including active/unsigned,
scope, limits and stop), flags (latest status per ref), access (latest explicit
right per ref/grantee), and devices (project-level id/active). Only the owner gets
administrative collections/events. Seats get filtered comment ids and empty
administrative collections. Per-task history still shows the underlying visible
events; no derived map is an independent source of authority.

## Reads, retrieval and index redaction

Read grants apply to original evidence and decision/dispatch events, not private
administrative events. Default is v3 visibility; per-original/per-viewer denial
wins, including for the original author. Owners retain their own audit view.
Evaluate rights at read time across the whole task, then apply v3 blind-review and
transitive ref/receipt taint. A directly denied original cannot be obtained by id
or a fresh search; quote chains are hidden. For indirectly tainted owner
rule/judge, only the v3 public decision fact survives: no text, ref, receipt or
proof. Known workflow facts (e.g. rule version, existence of a dispatch or candidate)
are not deletion of history. An ungrant is access control, not retroactive erasure
of data already seen, copied in unrelated text, independently obtained, or cached;
authoritative room operations always read a fresh projection. Do not serve cached
viewer snapshots after ACL/commission changes.

No persistent text index. Each query sanitizes the current viewer's filtered
records before matching or producing snippets, excluding proofs and public keys.
PEM private key blocks, Bearer credentials, common API/secret assignments,
common provider token shapes and JWT-like fragments are replaced with [redacted].
Only the safe representation participates in counts; a masked match retains its
original id and indexMasked:true. This is heuristic: unknown token forms can be
missed and benign strings can match. Do not place secrets in identifiers.
The authorized source, unlike an index snippet, remains exact. Access control
is independent of whether a scanner happens to recognize a secret.

## JavaScript entry points and scope

All v3 CLI/function operand counts remain unchanged. show/event/append bind the
explicit project and use verifyDevice. Legacy project(owner,events,task,viewer)
accepts only baseline device-free evidence; N2 commands and signed events
require ledgerFor(projectId,verify).project(owner,events,task,viewer). The bound
object also exposes append(dir,actor,cmd), show(dir,task,viewer),
event(dir,task,id,viewer), appendAssigned(dir,actor,binding,cmd) and
anomalies(dir,task,viewer), each exact arity. No settings or global verifier.

N3 authenticates an opaque seat token and passes only its trusted binding to
appendAssigned: exactly {project,task,line,job,seat}; it separately binds actor.
Never take binding from seat JSON. Only candidate/receipt/counter/comment with
the matching complete tuple are admitted. Reject mismatched actor/scope or a
replaced, voided or receipted job. Matching retries after a trusted credential
check can reconcile the identical committed event without a second effect.
Persist the non-secret binding for replay; the raw capability is never recorded.
After a scope denial, commit only a sanitized execution-anomaly row, no command
text or attempted token. Owner alone can read it via anomalies. These rejected
attempts are not accepted events and do not consume event sequence numbers.
Issuance/expiry of tokens, discussion sessions and desktop secret delivery are
N3. Trusted append still admits historical late evidence per N1; **never expose
that unscoped entry directly to a seat**.

Verification target: Node 24 with built-in SQLite, from the complete base tree,
run node --test. No install, network, git history, environment credentials or
real devices. The new storage tests use throwaway temp directories and fixed
synthetic signing material in memory, not private key files. For UI/README
regressions use the actual base's README, mods/workbench and tools/demo.py.
