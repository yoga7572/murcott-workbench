# The member door

The host takes one file at a time in the state folder. A terminal gets a seat
key, and the host resolves the current member when the file is taken. A
replaced seat no longer speaks for a member. Every program of the same system
user can read the secret; the key stops mistakes and guessed ids, not a
program that intends to pretend. No new authorization boundary is implied.

The host does not replay a taken request. It refuses pending requests at
startup, and stops advertising itself before draining requests at shutdown.
A member can ask what happened; the registered write handlers search their
stores first. Answer files and orphan requests expire after 24 hours. An
unknown outcome is not proof that anything failed. Only an explicit retry
can resubmit a write, and only a handler with a durable lookup may run again.

Wall-clock changes affect the request deadline and file retention. The
program's waiting duration uses a monotonic clock. Atomic file replacement
keeps partial JSON from being observed, not a durable transaction across a
machine power loss.

New secrets are synced before being linked into place. If opening or starting
the door fails, the host logs `murcott member: off, <message>` and runs without
member commands or member launch variables. An error stopping the door is
logged as `murcott member: <message>` and does not interrupt host shutdown.

The shell uses these transport outcomes (the same error codes and messages in
JSON; success prints the item or request result):

- `Nothing was written.` (not_written, exit 1): a fresh write that was not
  taken or was refused with no trace. Never use this promise for a retry.
- `Outcome unknown. Run murcott-shell request show <id>.` (unknown, exit 2):
  a write without a definitive answer, including a retry.
- `Murcott did not answer.` (no_answer, exit 1): a list or show read without
  an answer.
- `Murcott did not answer. Request <id> is still unknown.` (unknown, exit 2):
  the request lookup itself was unanswered; the id is the one being looked up.
- `Open the member again to use this command.` (invalid_caller, exit 1);
  `Murcott is not running.` (not_running, exit 1);
  `Invalid request id.` (invalid_argument, exit 1);
  `Request is larger than 1 MiB.` or `Unreadable request.`
  (invalid_request, exit 1); `Unknown command.` (unknown_command, exit 1).
- Parsing errors (invalid_argument, exit 1): `<command>: command not there yet.`,
  `Unexpected argument: <arg>`, `Unknown flag --<name>`,
  `Repeated flag --<name>`, `No value for --<name>`, `Missing --<name>`,
  `Invalid --limit`, `Invalid --status`, `Missing --title`,
  `Missing item or request id.`.
- Item validation, permission, availability and lookup refusals keep their
  original code and message (exit 1): `The items file is unavailable.`,
  `No such bot.`, `No such item.`, `No item <number>.`,
  ``No item <number> on this computer. `murcott-shell bot item list --all` lists them.``,
  ``Item <uid> was never made: a request named it, but making it failed. If it is still wanted, add it with `murcott-shell bot item add`.``,
  `That --cursor is not one this list printed.`, `--after takes an event id such as e41.`,
  and the bundled schema/store's original validation text (for example
  `<field> is <length> characters; the limit is <limit>. Put the details in a file and link it.`).
  The shell prints one line even if a validation message includes newlines.
- A successful `request show` prints the requested id and the known outcome
  (written or refused, exit 0; unknown, exit 2), including any available
  item number or refusal message. Other successful commands exit 0:
  add prints the item line (or `item <uid>`) with optional ` · already added`;
  list prints item lines or `<bot> has no items here.`, and optional
  `More: --cursor <cursor>`; show prints the item, `Version: <version>`,
  description, `Done means: <text>`, events, and optional
  `More: --after <event>`. Item lines are `item <number> · <status> · <title> · <chat>`.
  With `--json` success is `{"ok":true,"result":...}`, refusal or unanswered
  command is `{"ok":false,"error":...}`; the same exit codes apply.
