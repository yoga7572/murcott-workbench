# Project links v1 (N5)

N5 base: d998cc5a9c75aee5def30d15b1644f84c065394c. N5 R1 amends the
implementation at 33f9525 without changing wire version 1. Node 24, POSIX
local filesystem, no dependencies. This is the reusable host interface, not a new
ledger, UI, CLI, publisher, or wiki compiler. No product/CLI name, data-dir
setting or environment prefix is duplicated here. Source acquisition does not
start Git, follow repository URLs, inspect browser profiles, or contact peers.

## Bind once at the host boundary

Import `openLinks` from `core/project-links/index.mjs`. Construct it **in the
trusted host**, not from room JSON, with:
- projectRoot, optional wikiRoot, optional worktreeRoot: distinct, nonnested,
  existing, canonical absolute directories. Resolve an OS temp-dir alias before
  binding. project = basename(projectRoot); the disk path is not its identity.
  Do not mount two projects of the same identity in one host namespace.
- owner, seats: authenticated owner ID and array of admitted seat IDs; IDs match
  ASCII letters, digits, dot, underscore, hyphen, 1–128, excluding "."/"..".
  The caller of every operation supplies its own bound ID as the first argument;
  missing, blank or unknown fails. Never take this argument from message text.
  Give clients a bound facade, not the service, filesystem access, or this config.
- ledger.current(project,task,viewer): trusted synchronous lookup of the **current**
  visible owner rule or judgment; null if unavailable. It returns
  {project,task,id,actor,kind,text}, kind rule/judge. Do not return a redacted
  decision as an empty string, an old event as current, or unverified seat text.
  ledger.original(project,task,id,viewer) supplies the exact **authorized**
  {project,task,id,text} original for that viewer, or null. Adapters use the
  established viewer-filtered ledger projection, never caller-provided content.
  This module does not modify ledger format or fabricate an acceptance.
- factPins: trusted host's preapproved [{file,line,sha256}] for public environment
  paragraphs. The service does not discover secrets, choose wiki scope from a
  chat, or treat a Markdown header saying "public" as permission.

All methods are synchronous except watch notifications. Bad input, absent scope,
missing sources and conflicts throw (a watcher emits a sanitized error state).
Reads never choose an owner fallback. Use a fresh service on identity/config
changes. One instance serves a project; a restart discards pending proposals
and wiki scope, so it cannot silently apply yesterday's approval.

## Open, cite, watch and start a task (R8/R15)

scan(viewer) returns {version:1,project,documents}. Each document includes
file (relative), sha256 of the exact bytes, lines (original line text in order,
including a final empty element if LF-terminated), and parsed repos,
requirements, tasks, decisions and footer. Cite project, file, sha256 and
1-based line, not an independently generated summary. Herdr and both seats can
consume exactly the same source. Known credential-like source files fail closed.
A host should publish only reviewed, nonsensitive README/prd/changes documents.
Locations in the repo table are **data**, not additional roots for this service.

v1 Markdown is deliberately narrow. Read README.md, then recursively enumerate
*.md in prd/ and changes/. Hidden entries and symlinks aren't traversed. UTF-8
without BOM or NUL, <=2 MiB per file. No execution, inline HTML or remote links.
- Pipe tables need opening/closing pipes, a delimiter row with at least three
  hyphens per cell (optional colon alignment), and matching column counts.
  Recognized repository headings: Repo/Repository/仓库/倉庫/代碼倉/代码仓/倉/仓
  and Location/Path/位置/路径/路徑. The simple Markdown link `[Demo](./demo)`
  yields the label Demo; only the location cell supplies the actual location
  text, e.g. `./demo` with the surrounding backticks removed. No path is opened.
  Balanced inline code spans within cells (including inline evidence mixed
  with ordinary text) are accepted. Escaped pipes, spans crossing a cell
  boundary, and fenced/indented tables aren't interpreted.
- prd mentions R followed by digits and AC- followed by digits outside code
  blocks, with source line. Classic task headings are Task/Task ID/任务/任務/
  任务编号/任務編號 and Evidence/证据/證據, with R/需求 and AC/验收/驗收
  read only from their own columns. English headings are case-insensitive.
  Project package tables use 包 and 證據/证据 (an optional flat parenthetical
  descriptor is allowed), and may use 依據/依据 and 完成條件/完成条件. A
  package ID is N followed by digits and an optional ASCII letter suffix,
  e.g. **N1b 搬結構** yields N1b, and **N3 主機服務與命令列**（依賴 N2）
  yields N3, not N2. R/AC refs in a package row come from its basis, completion
  and optional explicit R/AC cells, in that order; not from evidence/title.
- The trailer is a single trailing STATE, NEXT, FAILED group in that order,
  keys beginning in column one and separated from values by whitespace or a
  colon (with optional spaces). Blank lines may appear between or after them;
  the whitespace and colon style are retained. Missing/duplicate trailer
  keys, duplicate task IDs, or an ambiguous recognized task table (including
  duplicate semantic headings): keep original lines, no write.
- taskDraft(viewer,{origin:'change',task,file}) returns project, source file/hash,
  line, evidence, task, r, ac and mapping. Or use {origin:'room',task,requirements}
  for a room-origin draft. With neither identifier, mapping is 未对应需求.
  It returns a draft, not a dispatch event or proof that every cited ID exists.
- watch(viewer,notify[,periodMs=500]) immediately reports {ok:true,snapshot}
  or {ok:false,error}, then watches directories for nested additions, replacements
  and deletions. Bound nonrecursive OS watches exclude symlinks and coalesce
  bursts at periodMs (20–60000 ms). A full check every max(2000,10*periodMs)
  milliseconds covers OS loss, directory replacement and the 256-watch budget.
  Only changed snapshots/error states notify; transient intermediate states may
  be missed. Keep one subscription per bound audience.
  Returned function stops it. A listener that throws on a later tick is detached.
  Do not let a stale snapshot masquerade as a successful read after an error.

## Diff, confirmation and divergence (R52/R53, AC-25)

For a trusted current owner rule/judge, call
`propose(owner,{change,task,event,STATE,NEXT,FAILED})`. No file, not even a
lock/temp file, is created by a proposal. Only an existing changes/**/*.md
(or direct changes/*.md) can be targeted. The service adds
ledger:<encoded-project>/<task>/<event> to one task evidence cell, appending
with " · " when it has content, without removing any existing text or
inline code. If it is already the whole cell or last appended pointer it is
kept, not duplicated. The proposal also updates the three trailer values.
All inputs are single-line values; no injected Markdown table cells.
Unchanged content, LF/CRLF and final-newline state are preserved. Mixed EOLs
aren't writable. The returned {version,id,project,task,event,file,baseSha256,
diff,diffSha256,afterSha256} is an isolated copy. Show the *entire* unified diff
to the owner. pending(owner) lists in-memory previews, discard(owner,id) drops
one. For a NEW explicit confirmation of that exact diff, call
`confirm(owner,{id,diffSha256,approve:true})`. Never connect propose directly
to confirm. The renderer must submit the reviewed digest, not fetch the latest
preview and approve that in its place.

On conflict, original stays unchanged; show the reason, rescan, regenerate and
review. The service rechecks the current ledger event/text, base byte SHA-256,
file/parent identity, stat version and mode; uses an exclusive same-file writer
lock, exclusive same-directory temp and atomic rename. Success returns
{version:1,file,sha256}; a second confirm of a consumed ID is refused.
After a lost reply, reacquire the source and compare the target digest, don't
blindly run a new proposal.

A change may have a column-one line
`DECISION ledger:demo/T1/r1: use shared source`; for multiline text use
`DECISION-JSON ledger:demo/T1/r1: "first\nsecond"` with a JSON string.
consistency(viewer,task,file) compares the UTF-8 SHA-256 of the exact payload
to the visible current ledger text. It returns status synced, 正本未同步 (reason
missing/ambiguous/changed; expected plus actual source line(s), text and hashes),
or not-compared when there is no visible current decision. A bare event ID in a
different task is not a match. Neither side wins automatically. A patch of the
evidence/footers does not rewrite a decision line.

## Environment evidence, wiki and worktrees (R54/R55, AC-26)

facts(viewer,query) returns matching **whole approved paragraphs** from
environment/**/*.md (including direct children) or the exact project-root
`環境事實.md`, with file, line, endLine, text and sha256. This root name is
a pin-only allowlist addition, not a blanket scan of root Markdown or a
scan/watch snapshot source. UTF-8 hash is over the paragraph lines joined with LF and no final
LF. Blank lines delimit paragraphs. Pins are tied to exact location AND content;
moved, changed or recognizable credential-like paragraphs produce no hits.
Unpinned text is never searched or used for counts. Host must personally review
public paragraphs before pinning: a scanner cannot identify every possible
secret. Never register account tokens or use real browser/credential directories.

Wiki starts with no scope. selectWiki(owner,[...exactPaths]) replaces it only
if ALL files validate; only index.md or wiki/**/*.md including direct children.
wikiSearch(viewer,query) searches selected paths only (empty query lists all
nonempty lines); returns file, line, text and full-file hash. A link inside an
approved file confers no access to its target. inbox/ isn't a searchable page.

Only a **new explicit owner selection** may call
`collect(owner,{task,event,approve:true})`. Format in a uniquely named UTF-8
inbox/*.md file: "Source: <ledger-pointer>\nSHA-256: <original-text-hash>\n\n"
followed by original text byte-for-byte, without an added LF. The source ID
is looked up afresh, not accepted with a seat-submitted body. A second explicit
collection is a second item, never an overwrite. Atomic hard-link publication
from a private temp in inbox/; no index edit, wiki-page write or compiler run.
Only return the receipt {version,file,source,sha256} after publication.
After an uncertain reply inspect inbox by source/hash rather than blindly retry.

attachWorktree(owner) is a separate setup action limited to the prebound
worktree. Its regular .gitignore must contain a literal /.meta with no later
negation. An existing matching .meta symlink is kept; a missing one is linked
to the prebound projectRoot; no other entry is replaced and .gitignore is never
edited. Host calls this hook at worktree creation. N5 doesn't create worktrees.

## Filesystem contract and verification

Assumes cooperative local writers and host-controlled directories. Refuses
symlinked path components and hard-linked source files; pins roots and compares
component and file identities. Same-directory rename preserves basic mode, not
arbitrary ACLs/xattrs. Portable Node offers no atomic file-content CAS against
an unrelated editor writing between the last check and rename; the host must
serialize those writers for a strict guarantee. This is not an adversarial OS
sandbox. A crash may leave .links-* staging/lock files; do not automatically
steal locks. An operator must first establish no live writer and inspect the
current hash. No claim of durability after power failure (no directory fsync).

From the complete supplied baseline on Node 24 run `node --test` (targeted:
`node --test tests/n5-links.test.mjs`). The checked-in demo is copied to
new temporary roots for each test. R1 additionally exercises the original
synthetic package-shaped Markdown through both parse and the service, rejects
stale and ambiguous updates in both formats, and checks the root facts pin.
No account, actual project, prior commit, Herdr installation, network, shell
command or wiki compiler is a test input.
