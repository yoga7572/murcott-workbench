# Dispatch v1

`core/dispatch/dispatch.mjs` runs one project's dispatches on a terminal backend.
Node 24, Unix, built-ins only. The caller owns authorization and the ledger; a
turn ending in the terminal is never a receipt.

```js
const fleet = createDispatch({terminal: open({socket}), spool})   // spool: private directory
fleet.register(ref, {project, task, ref, seat, line, job, rev, gen, tree})
await fleet.open(ref, {argv, path, name, issue})  // issue() returns the four seat variables
await fleet.send(ref, packetBytes)
fleet.status(ref)                                  // phase, seen, alive, idle, status, ended, fault
```

A dispatch is registered when it is opened, not at startup. `tree` comes from
`prepareWriter` or `prepareReview` in `workspace.mjs`.

## Open, then send

`open` starts the seat's native CLI in its own checkout and types nothing. A new
checkout may make the CLI ask for trust; the owner answers in the terminal.
`send` files the exact packet, reads it back, and types one line that names it.
It refuses unless the program reports itself idle.

Errors carry `notSent`. `true` means nobody received anything, and the same
dispatch may be tried again. `false` means the outcome is unknown: the dispatch
stays `unsure` and is never sent again, also after a restart. Assign the work anew.

The journal of a dispatch is a directory under `spool`: `route.json` before the
terminal exists, `terminal.json` with the launch label before the launch, so a
lost acknowledgment is found again and not started twice, `sending` while the
line is typed, `sent.json` after a positive acknowledgment. No credential is
written there. Each step syncs the file and its directory. After a restart `seen` is
`false` until `poll` or `open` looks at the terminal again. `poll` only looks.

`send(ref, bytes, still)` calls `still()` right before `sending` is written; it
throws when a newer dispatch took over. `say(ref, text, begin)` types later words
into the same program and does the same with `begin()`.

## Seat environment

The program gets the scoped N3 variables, `core/dispatch/bin` first in PATH, and
for a developer the checkout, branch and metadata paths. `issue()` runs only when
a program is about to start, because a new credential retires the previous one.

## Git and candidates

`prepareWriter` adds a linked worktree on a new branch at an exact commit, links
`.meta`, and makes Git ignore that link through the clone's own `info/exclude`
when the repository does not. `resume: true` finishes the same plan after an
interruption. One dispatch may write in a checkout. The next round of the
same line takes it over: `continueWriter` checks that it is still on its own branch, and
`claimWriter(tree, key, after)` hands it on from `after` and from nobody else. The host
does this only while the program of the earlier round is idle or gone. `prepareReview` exports the
pinned commit as read-only files without `.git`; links and submodules are
refused. It writes to a hidden draft, compares it with the commit and then renames
it; `resume: true` replaces an unfinished one. `assertCapacity(parent, max, roles, own)`
counts the checkouts of developers in the parent, without `own`, the place the same dispatch
already holds. `roles` maps a path to the role in the route the host recorded for it. That
record decides, not what is in the folder. Only a folder without a record counts by its `.git`.

`removeWriter(tree, agreed, recycle, source)` gives a checkout to the recycle area and keeps
the branch. It refuses while `unsaved(tree)` finds a change in no commit or a file marked
`assume-unchanged` or `skip-worktree`, and while more than `agreed` files that Git ignores
would go. `removeReview(tree, recycle, source)` does the same with the folder of a review
route, without questions. The host calls the first only when the owner presses *Release*,
and the second by itself once the review is over. Nothing here deletes a branch or a folder
a seat was given.

`recycle.mjs` is that area. `openRecycle(dir, {clock, changed})` has `take(tree, source)`,
`list()`, `empty(ids)` and `sweep()`. `take` writes a record, renames the folder into `dir`
and then lets Git end the registration with `git worktree remove`, which finds no folder any
more and deletes only its own notes. What those hold of submodules moves along first. If a
step fails, the folder goes back. If the rename crosses file systems it throws
`recycle_elsewhere`; there is no copy and no deletion instead. `sweep` deletes what has been
there for seven days by `clock`, and finishes a registration that was cut short.

`exportCommit` writes the exact files of a commit into a new directory for the host's
checks ([app-v1](app-v1.md)). It ignores the commit's own `.gitattributes`, which could
leave files out of an archive, and refuses nothing: links stay links and submodules are
empty directories.

`bin/murcott candidate` reads HEAD and the working state and posts that commit
with a machine-readable `N7` line. It is the seat's own statement. Show the diff
of the commit, not of the checkout.

## Terminal backends

A backend implements `create`, `inspect`, `send`, `read`, `close` and `list`
(see [ui-v1](ui-v1.md)). `inspect` may add `status`, the program's own word. An
error from `create` or `send` sets `notSent: true` only when the request
positively had no effect. For Herdr these are the kinds decided before typing:
`not_found`, `finished`, `blocked`, `status_mismatch`, `invalid_params`, `denied`,
`config`, `machine_unknown`, `needs_target`, `needs_update`. `unavailable` and
`cancelled` prove nothing. A program that says `done` has no atomic guard: the
Core can only be asked to type if `idle` or `working`.

## Tests

`node --test` uses disposable repositories and an in-memory backend. The full
round on a real Core is opt-in and needs an empty, disposable one:

```sh
MURCOTT_REAL_CORE_SOCKET=/absolute/core.sock node --test tests/app-real-core.test.mjs
```

Its program is synthetic. It shows nothing about a provider's login or its status reports.
