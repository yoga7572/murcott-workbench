# Orca terminal backend

Murcott can use an existing local Orca app through its CLI. This does not start
Orca, start a server, pair a remote host, install a provider, or change the
default Herdr configuration. In the host's trusted `app.json`, replace only
the terminal section, for example:

```json
{
  "backend": "orca",
  "bin": "/absolute/path/to/orca",
  "userData": "/absolute/path/to/orca-profile",
  "home": "/absolute/path/to/seat-home"
}
```

Both directories must already exist. `bin` may be omitted (resolve `orca`
using the host's PATH). The profile must be the one used by the running
application; the CLI receives `ORCA_USER_DATA_PATH=userData` and
`HOME=userData/home` as in the supplied prototype/sample setup. `home` is
the HOME explicitly passed to the configured seat program. Keep the profile,
seat configuration and executable under the control of the host operator.
An optional absolute `socket` is accepted for configuration compatibility;
Orca does not connect to that socket. When omitted, the diagnostic path in
the existing host surface is the profile path.

The host keeps launchers in its private `ROOT/orca-launch` directory. The
filename is the dispatch UUID, created exclusively with mode 0600; the
script removes its own name before executing the configured seat. The
environment is never included in the Orca command arguments. Failed
creates remove their launcher, even if the create acknowledgment was lost.
A terminal that has been created but has not yet opened the launcher at
that instant may therefore need operator attention. Do not retry a create
by guessing from an incomplete list. Recovery looks for the exact UUID in
the local terminal title and refuses ambiguous or truncated lists. The
handle also retains Orca's runtime and process-incarnation IDs; a new app
runtime is not silently treated as the old process. If a user renames a
terminal and removes its label, automatic recovery is not guaranteed.

Only explicitly recorded local terminal facts are used. `turn` remains null:
a count of observed working/done transitions cannot establish the actual
provider turn, especially across polling gaps or host restarts. An accepted
input is not proof of a started turn. `started` is null unless the CLI
provides a boolean; the existing core still decides work completion from
ledger receipts. Screen tails do not establish full history; explicit
truncation yields false and otherwise completeness is unknown. In the
current surface an unknown completeness is presented as partial; changing
that surface is outside this package.

Before sending, the backend checks the local runtime, terminal identity,
writability, and idle facts; an observed permission wait blocks sending.
The CLI provides no atomic idle/identity guard in the samples, so a change
between inspection and send is not prevented by this adapter. A positive
preflight refusal or CLI evidence of no effect is safe to retry; a timeout,
malformed ACK, signal, or ambiguous runtime failure after starting a send
is not. No automatic retry is performed. Preflight read operations may
fail without any input having been sent. The CLI has a 30-second deadline
per invocation; worktree discovery retries only selector-not-found for up
to 20 waits at 500 ms each.

Tested with a synthetic CLI that follows the supplied Orca 1.4.318 envelopes.
Nonempty agent records, permission-wait payloads, successful tui-idle waits,
lost acknowledgments, and post-launch timeouts/malformed output are fixture
assumptions, not verified native Orca behavior. Real macOS, Orca, the
provider and interaction with the operator's active UI require independent
acceptance.

On opening the backend, the dedicated private spool is checked before the first
operation. Only regular, single-link, owner-owned mode-0600 UUID launchers older
than 24 hours are eligible. A successful complete local terminal listing must
show no matching label (even a disconnected entry is retained). Fresh files,
unrecognized names, symlinks and files changed during inspection are left alone.
If the listing is unavailable, incomplete or omits hosts, no files are removed.
A leftover that cannot be inspected or removed (for example EPERM) is skipped and
the backend keeps working; the file, which holds seat credentials, stays until a
later opening or the operator removes it.
Do not share this spool with other applications; the rule assumes ordinary
launches cannot remain in progress for 24 hours. A terminal renamed by the
operator may lose its label, so this is not proof of absence in that case.
