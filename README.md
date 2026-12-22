# Murcott

Murcott is a lightweight workbench for people and coding agents to discuss a change, inspect the same candidate and keep delivery separate from acceptance.

## Run locally

Use Node.js 24 with its built-in SQLite module. The command line needs no dependency install. This example creates an isolated local ledger with synthetic CSV export data.

```sh
(
  set -eu
  node --test
  workspace="$(mktemp -d "${TMPDIR:-/tmp}/murcott-demo.XXXXXX")"
  trap 'rm -rf -- "$workspace"' 0
  trap 'exit 1' HUP INT TERM
  node core/room.mjs demo "$workspace/data"
  node core/room.mjs brief "$workspace/data" demo export product
  node core/room.mjs brief "$workspace/data" demo export reviewer
  node core/room.mjs view "$workspace/data" demo export 123 product
  node core/room.mjs note "$workspace/data" demo export 'Which cases still fail?' panel
  node core/room.mjs get "$workspace/data" demo export ex1 product
)
```

The tests do not judge by the clock: deadlines of the product are rung by hand in them. One limit ends a test that hangs, 300 seconds, or `MURCOTT_TEST_STUCK_SECONDS`.

Every command after `demo` names the project the caller expects (`demo` here). A ledger records its project and format version when it is created and refuses a different project or an unknown or older format. All reads require an explicit viewing seat as the final argument. Use `product` only when the host has bound the caller to that owner. Pass an empty TERM for an unfiltered view.

The example records completed work on a development line, an independent review line on the same candidate, and a failed review. A short phone number still appears in the export. Adding a discussion note leaves that finding intact. The example removes its temporary directory on exit, including when a command fails.

To use the browser workbench with a real agent, follow the [quickstart](docs/quickstart.md).

## What is here

- `core/ledger.mjs` stores an ordered local history of decisions, assignments, candidates and receipts. A stale receipt remains searchable.
  - A task can have several live dispatch lines at once. Each dispatch names its `line` and `role` (`dev` or `review`); a review dispatch names its `target` candidate. A new dispatch replaces only the previous dispatch on the same line; late work from a replaced seat is kept and marked obsolete.
  - An owner `rule` states what it voids: `"*"` for every dispatch, or a strictly ascending list of job identifiers (not dispatch event ids) (empty: none). Lines it does not void stay current; a judgment made before the current rule is flagged `decisionPredatesRule`.
  - A dev dispatch may `reuse` an existing candidate id; otherwise a candidate id cannot be delivered twice within a task. Reuse takes effect only on delivery of that same candidate.
  - Anyone may file a counterexample on a candidate. One filed by a seat commissioned for that candidate counts as a review finding, even without its optional tuple.
  - A review seat cannot see peers’ findings or discussion on its candidate, how many records are withheld, or the owner’s verdict until its live assignments there have receipts. See the [v3 protocol](docs/ledger-v3.md) for attribution and redaction, as amended in [v5](docs/ledger-v5.md).
  - `get` returns one event by task and id (author, text, sequence number, obsolete flag), independent of search.
- `core/room.mjs` retrieves the original request, current decision, candidate and exceptions. It supports discussion and targeted search.
- `mods/workbench/` contains the Herdr panel source. It expects the two modules in the host’s `mods/workbench/` directory and a separately initialized local ledger in `workbench-data/`. The host is built separately.

## Evidence and trust

For a review, share the repository, exact commit, file and symbol, decision reference and test result. Readers can inspect the same revision with `git show <commit>:<path>`. Keep personal chat, credentials and runtime databases outside version control.

The ledger trusts the caller to bind identity and protect access to the files. A terminal status or a chat message cannot establish authorization. The local panel posts discussion only. Authenticated cross-device routing is still under development. The trusted panel host must supply `project` and `viewer` props; missing bindings disable reads and notes. The isolated demo explicitly opens project `demo` as `reviewer`, not as the owner. Panel labels support `locale` values `zh-CN` (default), `zh-TW`, and `en`.
