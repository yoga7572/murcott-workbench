# Rex2

Rex2 is a lightweight workbench for people and coding agents to discuss a change, inspect the same candidate and keep delivery separate from acceptance.

## Run locally

Use Node.js 24 with its built-in SQLite module. The command line needs no dependency install. This example creates an isolated local ledger with synthetic CSV export data.

```sh
node --test ledger.test.mjs integration.test.mjs
workspace="$(mktemp -d)"
node room.mjs demo "$workspace/data"
node room.mjs brief "$workspace/data" export
node room.mjs view "$workspace/data" export 123
node room.mjs note "$workspace/data" export 'Which cases still fail?'
```

The example records completed work and a failed review. A short phone number still appears in the export. Adding a discussion note leaves that finding intact. The temporary directory belongs to this example and can be removed afterwards.

## What is here

- `ledger.mjs` stores an ordered local history of decisions, assignments, candidates and receipts. A stale receipt remains searchable.
- `room.mjs` retrieves the original request, current decision, candidate and exceptions. It supports discussion and targeted search.
- `workbench/` contains the Herdr panel source. It expects the two modules in the host’s `mods/workbench/` directory and a separately initialized local ledger in `workbench-data/`. The host is built separately.

## Evidence and trust

For a review, share the repository, exact commit, file and symbol, decision reference and test result. Readers can inspect the same revision with `git show <commit>:<path>`. Keep personal chat, credentials and runtime databases outside version control.

The ledger trusts the caller to bind identity and protect access to the files. A terminal status or a chat message cannot establish authorization. The local panel posts discussion only. Separate simultaneous assignments on one task and authenticated cross-device routing are still under development.
