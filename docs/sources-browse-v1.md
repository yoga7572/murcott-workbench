# N4 R1: session listing and context, API v1

These exports extend [sources protocol 1](./sources-v1.md) in
`sources/index.mjs`. They use the same host-authenticated
`{project,viewer}`, current catalog, original IDs and on-disk schemas.
No new SQLite tables or migration: a valid N4 index works as-is. No SQL,
viewer override, plugin code, raw path or catalog selection comes from seat
input. N3 may wrap these exports using its own authenticated binding.

```js
import {listSessions,getContext,get} from './sources/index.mjs';

const result = listSessions(c, principal, {limit:10});
if (result.shown) {
  const id = result.sessions[0].latestId;
  const window = getContext(c, principal, id, {before:2, after:2});
  // Use the same authorized ID with get() if a full original is needed.
}
```

## List CLI sessions

`listSessions(c,p,{scope='project',limit=25,others=[],plugins}={})`
returns `{total,shown,truncated,sessions}`. Limits are integers 0–500.
Each visible group is `{session,project,kind,machine,at,count,latestId}`.
`session` is an opaque grouping ID, not a credential or a get ID.
`count` counts only verified original records visible to this viewer.
There is no zero-count placeholder for an entirely hidden or stale group.
`at` is the latest visible timestamp, or null. `latestId` is the last verified
visible record in source order, independent of clock skew. Groups sort by
`at` descending (null last), then project and grouping ID.

The group boundary includes the project and source registration. Claude Code
uses its sessionId, falling back to the registered file for records with no
sessionId. Codex uses its active session_meta ID or boundary when that ID is
absent. Records without a usable Codex session boundary are not combined with
unrelated rows. A change of cwd within a session does not move all records to
the new project: each record is checked separately. Do not infer that one
provider session mirrored into two registered sources is a single group.

Scope means the same as search: project by default; only the owner of each
selected project can use host-bound `others` in all scope. Wiki is owner-only
and returns no CLI sessions. Source sharing remains the responsibility of
the trusted catalog: a private file must not be registered as project-public.

## Context by exact original ID

`getContext(c,p,id,{scope='project',before=3,after=3,plugins}={})` supplies
one project and one existing original ID, from search or from `latestId`.
Each radius is an integer 0–50. Success is
`{status:'OK',anchor,before,after,truncatedBefore,truncatedAfter}`.
Rows use the same original ID and metadata as `get` and include a masked
`snippet` (up to 360 UTF-16 code units without a split surrogate pair) and
`textTruncated`. No raw binary bytes in a window.

Both neighbour arrays are in ascending source order. The nearest **visible**
records count against the radius. In CLI files, stay in the anchor's session
within that registration; ledger events stay in the same registered task
(order by sequence); Git lines stay in the same committed path (order by
line, excluding the commit record). Single-original sources (Markdown,
attachment, terminal snapshot and Git commit) return the anchor only.
A truncation flag is true only when there is at least one additional
authorized, verified record on that side; the flag does not count skipped
records. Locators for visible records still name original lines/offsets as
in `get`; they are not a count of accessible rows.

An unavailable anchor returns only the same failure status as `get`, never
a window near a replacement or a nearest searchable match. Every candidate
goes through N4's scope, current viewer and anchor policy, descriptor binding,
current source and original hash checks before use. Changed, revoked, hidden,
and out-of-project records cannot contribute to rows, per-session counts,
the first/last reference or truncation. Bounds and snippets apply after
authorization. No results should be cached across viewer or authorization
changes. Files still follow the v1 source consistency and trust assumptions.

Run `node --test tests/n4-r1-context.test.mjs` on Node 24 with built-in SQLite
and Git, then `node --test`. Fixtures create only temporary local sources.
