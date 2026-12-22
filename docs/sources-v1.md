# N4 / original sources protocol 1 (Node 24, local host)

`sources/index.mjs` is N3's synchronous host adapter. No new CLI, environment
variables, network service, packages or changes to the existing ledger. A
reference names original evidence, not an AI summary. No embedding, generated
wiki, automatic home-directory discovery or background capture.

## Provisioning and principals

Example (variables denote host-verified *canonical absolute paths* and bound
IDs, not fields accepted from a seat). Plain JS objects shown here are not
authentication tokens.

```js
import {pinRoot, initialize, captureTerminal, rebuild, search, get, setAccess}
  from '../sources/index.mjs';
const c = {project:'demo', owner:'person', ledger:ledgerDir, dir:newPrivateDir,
  cas:privateCas, roots:[pinRoot(repo),pinRoot(approvedWorktree)], sources:[]};
const owner = {project:'demo', viewer:'person'}; // from trusted N3 binding
initialize(c,owner); // ONCE; requires the base ledger, refuses existing dir
const hash = captureTerminal(c,owner,() => receiptCaptureBytes);
c.sources.push({kind:'terminal',key:'delivery7',machine:'mac1',cas:privateCas,
  hash,commit:fullCommit,author:'dev',at:receiptUtcMs,
  anchor:{task:'task1',event:'receipt7'}});
rebuild(c,owner);
const p = authenticatedPrincipal; // never take viewer, project or config from query JSON
const results = search(c,p,'--dry-run',{limit:10});
if (results.shown) get(c,p,results.hits[0].id);
```

N3 invokes the capture callback at receipt time with the exact bounded **output**
from its authenticated hc transport, not command syntax, ANSI interpretation or
a later terminal scrape. The callback must return bytes/string synchronously.
Record the returned content hash, commit, machine, time, author and ledger
anchor with the receipt's durable external catalog. Rebuild reads that snapshot;
it never calls hc. Raw snapshots may contain secrets: protect the CAS like the
originals. This package does not launch Core or implement a live hc client.

Keep project/owner, enrolled roots and the registered source descriptors outside
the disposable index. Pin only independently verified repo/worktree roots at
pairing. Their real paths, filesystem identities and initial .git marker are
bound in the authority at initialization. Do not reconstruct identity from an
incoming path. A replaced directory/marker, changed enrollment, wrong ledger or
wrong index fails closed. If the repository really moves, stop and re-enroll via
an explicit administrative migration preserving denials; v1 has **no** automatic
migration or discovery. Generic directories are supported for synthetic roots.
This is not tamper protection against a privileged writer who can change files
in place, copy the authority, or replace a whole host. Keep databases and
canonical path ancestors private, on a local filesystem. Seats never get DB,
catalog, CAS, plugin-loading or raw-source access.

The `setAccess(c,owner,{id,viewer,allowed})` call edits the
non-rebuildable local denial table. Use `viewer:'*'` for everyone including
the owner. Allow clears only the specified denial, never overrides another
denial, a denied ledger grant, blind review, scope or source removal. Rules
cover the registered logical slot across content revisions. Keep source keys
unique and stable, do not republish the same protected original under a public
alias. Revoking cannot erase copies a reader already made. `access.sqlite`
holds project binding and denials, NOT searchable text. Do not delete it to
repair an index. Remove **only** `index.sqlite` when offline, then rebuild.
A missing authority never bootstraps itself. Each rebuild replaces the whole
index in one SQLite write transaction; a read before a successful rebuild
fails rather than reporting a misleading successful empty result.

## Catalog and source plugins

Each descriptor has `{kind,key,machine,...}`. Safe keys, machine names, actors
and task/event identifiers are nonempty ASCII letters/digits or `_.:-` (max
128), not credentials. Exact files only. Each unanchored external source
defaults to owner-only. Use `share:'project'` only for intentionally public
project evidence, never peer review. For anything produced on a dispatch,
including a private session, file or terminal snapshot, provide
`anchor:{task,event}` referencing its originating ledger record (e.g. the peer's
actual private evidence/receipt, not a public dispatch that merely names it). One descriptor
is one sharing boundary; mixed-private sessions require separate authorized
sources or must remain owner-only, not a public declaration. Anchors use the
current filtered ledger projection; hidden and partially redacted anchors do
not grant access to *any* bytes. Ledger extracts themselves skip redacted rows.
No author tag in content authenticates a seat or grants access.

* **ledger**: `{task}`; slot = immutable event ID, read using the base
  `show(ledger,project,task,viewer)`. Hash the immutable event envelope, not
  projection flags that change with the current dispatch. Return the command
  JSON with proof and public-key material excluded. Author = bound ledger
  actor, version = sequence. The base protocol records no wall time: null,
  never a fabricated timestamp.
* **git**: `{repo,commit,path?}`; repo must be an enrolled root, commit a full
  hex ID. Slots `commit` and optionally `L1` ... `Ln`. Reads the exact local
  object with git cat-file, never current working contents, aliases or tools
  configured as text converters. UTF-8 file lines are 1-based, offsets and
  lengths are bytes; LF not included, CR retained. Commit object supplies
  author and timestamp, full commit is the version. No fetch.
* **claude**: `{file}`; authorized Claude Code JSONL, each user, assistant or
  system row needs its *own* absolute cwd. Read message string/typed content.
  Slot is physical `L<n>`, including skipped lines in numbering.
* **codex**: `{file}`; session_meta and turn_context set cwd, each response_item
  or event_msg may override it for that row. Missing/invalid boundaries and
  malformed JSON clear inherited authority; unrecognized records are not
  indexed. At every emission resolve cwd against registered real roots by path
  components (also for direct reads). A sibling with a common prefix or an
  escaping symlink does not qualify. JSONL metadata reports the source role,
  record/active-session ID when available, and source timestamp in UTC ms.
  This schema deliberately does not index arbitrary internal reasoning,
  provider state, or fields it does not recognize.
* **terminal**: `{cas,hash,commit,author,at}`, slot `snapshot`. UTF-8 snapshot
  stored once by content hash, not by a mutable terminal name. At and author
  come from the receipt. A changed CAS file is not served.
* **markdown**: `{area,file,author?,at?,version?,binary?}`, slot `file`. Areas
  `meta-harness`, `wiki` and `attachment`. This last subtype implements R27
  attachments without a seventh plugin. Text files are response text; an
  explicitly binary attachment contributes metadata only and returns verified
  opaque bytes to authorized readers, never a decoded/searchable text preview.
  Without a version label the file's SHA-256 is its content version. An
  unavailable author or time stays null rather than inferred from a filename.
  If credential-like octets are visible in a binary, get returns a mask marker
  instead of bytes. Do not publish sensitive binaries to seats. The text masker is not OCR,
  archive inspection or binary sanitization.

Trusted plugins implement `rows(ctx,descriptor) -> Map<slot,row>` and optional
`read(ctx,descriptor,slot,safeLocator) -> row | null`. A row has raw bytes
(Uint8Array or string), `body` (display/search text), JSON-safe `loc`, nullable
`author,at,version`, optional `safe,indexMasked,binary,context`. Locators must be
non-secret; raw bytes never go in locators. Report missing sources using
ENOENT. `ctx.history(task)` is this operation's viewer-filtered Map by event ID.
Pass a fixed, vetted plugin registry to rebuild and read (builtins by default),
never user-provided code. Builtins bound individual input files to 32 MiB;
larger sources must be exported as smaller authenticated original segments.
All source files should be immutable during one operation or append-only
logs. No filesystem sandbox or guarantee against concurrent hostile rewrites.

## Fetch, search and errors

IDs are `source/slot@fingerprint`, where fingerprint covers project, descriptor,
slot, raw SHA-256, locator, author, time, version and contextual cwd. Keep the
full ID. By-ID lookup uses the indexed logical key, not relevance, mention
count or search text. It revalidates access, source registration and original
hash before returning. A JSONL pointer includes byte offset/length, physical
line, a prefix fingerprint and context-boundary offsets. Direct retrieval reads
the selected row and its context rows, verifying the prefix (not parsing the
whole conversation). Immutable Git content and live ledger policy can require
reading a blob or replaying the task even for a single hit. Context-only edits
may conservatively mark later rows changed. A rebuild produces new IDs for
changed evidence, never retargeting an old ID to replacement bytes.

`get(c,p,id,{scope='project',plugins}={})` returns status OK plus identity,
SHA-256, kind, author, time `at`, version, machine, location, binary, masked,
and text (or bytes). On failure, status only: CHANGED 原件已变更, MISSING 原件缺失,
DENIED 无权读取, NOT_FOUND 未收录该编号, UNREADABLE 无法验证或读取. Do not substitute
another hit. Invalid calls, incompatible/missing stores and project mismatches
throw, with no hits or bytes. A source removed from the authoritative catalog
is denied even before rebuild. Never treat a thrown error as an empty search.

`search(c,p,query,{scope='project',limit=25,others=[],plugins}={})` returns
`{total,shown,truncated,hits}`. Nonempty literal, no NUL, limit 0..500.
Three or more Unicode code points: lowercase + FTS5 case-sensitive trigram
MATCH with doubled embedded quotes inside one quoted phrase. Shorter: literal
instr, not LIKE or FTS. No implicit stemming, operators, fuzzy fallback or
regex. Validate each indexed candidate against current bytes, masking and
authorization **before** counts, pagination or snippets. Results sort by
timestamp descending, null last, ties by project and stable ID. Default project
excludes wiki. Only a verified owner of every selected catalog may select
`all` with a host-supplied list of other projects (excludes wiki); `wiki`
selects only the bound project's explicitly designated wiki. Choose that scope
explicitly for wiki gets, too. Fetch a cross-project hit with the authenticated
owner's binding to that project, not a forged project field from a seat.

Secrets are masked *before* FTS writes and again when rendering. SHA-256 covers
unmasked original bytes; it is not proof of authority or independent authorship.
The display of a masked text original intentionally differs from its exact
bytes. No persistent query, raw event JSON or summary cache. Heuristics cover
common token formats, Authorization headers, env assignments and private-key
blocks; unknown formats can be missed. In-flight reads use operation-local
policy snapshots; never cache reader results across calls. Scanning matching
candidates to enforce live visibility costs more than returning stale counts.
No claim here about live provider format coverage, network hosts or hc support.

From the complete base checkout on Node 24 with FTS5 trigram and Git on PATH,
run `node --test tests/n4-sources.test.mjs` and then `node --test`. Tests use
only temporary files, an isolated Git repo, a real SQLite ledger/index and
synthetic saved CLI/terminal records. No real accounts or sessions required.
