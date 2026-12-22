# N2 ledger and room protocol v5 (SQLite format 4)

Baseline: 75c8bdc5299ac4a90d6a608692d3151d6da94cc1. This amends the
[event and room contract v4](ledger-v4.md). Other command fields, trust checks,
viewer rules and entry-point operand counts are unchanged.

## Mandate record

An owner mandate now requires all of: id, task, kind, ref, trigger, actions,
lines, seats, maxSeconds, maxRounds, maxUnits, stop, expiresAt, plus the existing
tier-3 sig rules. ref remains an earlier event in this task; it anchors the
authorization and is not itself a trigger or a request to execute anything.

- **trigger:** One exact string. candidate means a candidate delivery event in
  scope. receipt means a delivery receipt with work = DONE in scope; BLOCKED
  does not count as completed delivery. No arbitrary strings, scripts, external
  event names, clocks or timetable expressions. This describes what a later
  executor can match, not code executed by the ledger.
- **expiresAt:** Positive integer UTC Unix epoch **milliseconds**, at most
  8,640,000,000,000,000 (the representable UTC Date limit). The instant is
  exclusive: execution eligibility ends at that instant, not after it. No
  date strings, floats, local timezone conversions, missing-value defaults or
  unit guessing. For example, 1893456000000 means 2030-01-01T00:00:00.000Z.
  It is independent of maxSeconds, which remains a budget in seconds.

Both fields are persisted exactly in the event body and reproduced in the
owner's n2.mandates projection. A mandate's active flag is solely its recorded
lifecycle (not revoked), not permission to execute now. N2 neither consults
the clock nor alters history as time passes; even a mandate with a historical
expiresAt can be audited and explicitly revoked. Other seats do not gain
visibility. R48/R49, event matching, deadline comparison against a trusted
clock, any budget enforcement, scheduling, plugin selection, and actual
execution remain in N8 and cannot be invoked through this package.

## Signing and stored versions

The signed domain array's version is now **5**, and every proof follows the
existing canonical rules (sort fields, preserve array order, remove only the
top-level sig, SHA-256 then Ed25519). For a mandate, both trigger and expiresAt
are in the canonical action as written; changing either independently invalidates
the signature. The verifier does not fetch values from the environment and
does not fill them in. An unsigned no-device mandate remains a marked audit
record, not a device-confirmed authorization.

Public JSON declares protocol:5. SQLite requires both format markers to be
4. A format-3 candidate store is refused for reads and writes, even if no
mandate was written. Old mandates without these fields cannot safely be
replayed as current authorizations; there is no implicit migration, backfill,
resigning, or format-marker edit. Use a fresh directory for this unreleased
candidate. If old data must be retained, keep that store intact for explicit,
separately reviewed export/migration; any new authorization must specify both
fields and be approved again. Do not transplant old proof bytes into v5.

Run node --test on Node 24 in the complete tree. Regression fixtures check
the wire shape and both field mutations individually, append and reopen a
signed temporary ledger, verify a tampered body is rejected at replay, and
exercise the staged desktop CLI and panel with the new record.

## BLOCKED before delivery (2026-12-22)

`receipt` may omit `cand` when `work` is BLOCKED and the dispatch has delivered
no candidate. DONE always names the candidate, and so does BLOCKED once there is
one. The projected record has `cand: null`. The receipt closes the dispatch.
Format and wire numbers are unchanged and every existing format-4 ledger reads
as before. A build from before this change refuses a ledger that holds such a
receipt, so do not go back to one after writing it.

## Host checks (2026-12-22)

A `dispatch` may carry `checks`: 1 to 64 shell commands, in the owner's words. The
app writes them from `project.checks` when the owner dispatches. They are the only
commands the host ever runs for a candidate of that dispatch.

`check` records what the host found on one candidate. Fields besides id, task and
kind: `rev`, `gen`, `job`, `seat`, `cand` (the tuple of the development dispatch),
`ref` (the candidate event), `start` (`auto`, or `owner` when the owner pressed the
button) and exactly one of:

- `results`: one entry per dispatched command, all of them, in their order. The
  ledger refuses any other command. Each entry is exactly `{command, exit, signal,
  timeout, ms, bytes, sha256, tail}`. `exit` is null when a signal ended it.
  `bytes` and `sha256` cover the whole output, stdout and stderr in the order they
  were printed. `tail` is its end, at most 4000 characters, without terminal control
  codes and with known credential shapes masked.
- `reason`: why nothing ran. `dirty` (uncommitted content), `not_head` (the
  candidate is not the commit the checkout stands at; a host from before this reason
  refuses to read a ledger that has it), `unreadable` (the host
  could not look at the checkout), `commit_missing`, `host_error`.

A candidate may be checked again; the last event of its dispatch counts and the
others stay. A replaced dispatch keeps its results, for its own commit.

**Authority.** Tier 1: evidence, not a decision. Only the owner's identity may write
it, and in the app only the host process has that identity; a seat's credential is
refused. It has no `sig`, and `unsigned` is null: no device confirms what a program
printed, and a check accepts nothing. No seat is shown the event. Its `tail` is
output of the candidate's own code under the owner's name, and there it could pass
for the owner's words.

Format and wire numbers are unchanged and every existing format-4 ledger reads as
before. A build from before this change refuses a ledger that holds `checks` or a
`check`, so do not go back to one after the first new dispatch.

## Projection amendments (2026-12-22)

These change what a viewer is shown, not the stored format. They replace the
matching sentences in the v3 and v4 documents.

- **Rulings.** A ruling binds every seat, so its text is always shown to a viewer
  who may read the ruling. When it cites evidence concealed from that viewer,
  only `ref`, `sig` and the attribution derived from the citation are removed.
  A ruling without `ref` therefore means a withheld citation. The owner's words
  are sent as written, so do not paste a reviewer's finding into one while
  another review of that candidate is open. Judgments keep the v3 rule.
- **Counterexamples.** A counterexample is obsolete only when its candidate is no
  longer live (not delivered by a live development dispatch and not targeted by a
  live review). Replacing or voiding the reviewer does not retire it. As a result
  `obsoleteCurrentCounterexamples` stays in the brief but is normally empty.
- **Blind review.** A viewer is blind on a candidate until all its live reviews of
  it have receipts (v3). While it is blind anywhere, `hiddenCount` and
  `redactedCount` are null, meaning withheld and not zero. On that candidate the
  owner's judgment is absent and the development line's `verdict` is `HIDDEN`,
  whether or not there is a judgment. Once another seat has been given a review of
  the candidate, speech and counterexamples from every other seat are concealed
  too, because a seat that is not blind can repeat a peer's finding. Speech from
  before that, the owner's words, and candidates and receipts stay visible. All
  of it returns when the viewer submits.

## Credential shapes (2026-12-22)

`mask` in `core/ledger-index.mjs` holds the only set of rules. Host search and the
source index in `sources/` both use it. It covers labels in English and Chinese
with half- or full-width colons, `DB_PWD=` style variables, `user:password@` in
URLs, `--password VALUE` flags, cookie and authorization headers, JSON escaped
inside JSON, and common provider prefixes. It is still a heuristic. Rebuild an
existing source index after upgrading, because the old file keeps what it stored.
The rules also refuse new event IDs that look like credentials. IDs already in a
ledger are not checked again, so adding a rule cannot make a ledger unreadable.
