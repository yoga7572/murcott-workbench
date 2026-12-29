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
