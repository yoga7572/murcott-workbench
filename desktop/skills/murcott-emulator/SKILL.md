---
name: murcott-emulator
description: >-
  iOS Simulator control from inside Murcott, with the live device view in Murcott's
  emulator pane. Use when driving a booted Apple Simulator on macOS: taps,
  gestures, typing, hardware buttons, rotation, and the accessibility tree, or
  when an iOS change needs simulator evidence. For an Android device or emulator
  use the Android emulator skill; build and install the app with xcodebuild or
  simctl first.
license: Apache-2.0
---

# Murcott Emulator

This discovery stub loads the version-matched guide from the Murcott executable used for this session.

Prefer Murcott over raw `serve-sim` or direct `simctl` for simulator control inside Murcott; it
handles device scoping, helper lifecycle, and worktree context.

## Resolve the CLI for this session

Choose the executable once and reuse it for every later command:

- If the `MURCOTT_CLI_COMMAND` environment variable is set, use its value. Murcott exports it
  in sessions it starts when it knows their executable, such as WSL terminals and agent
  chats.
- Otherwise, in a dev checkout whose session exposes `MURCOTT_DEV_REPO_ROOT`, use `murcott-shell-dev`.
- Otherwise, on Linux outside an Murcott-managed terminal, use `murcott-shell-ide`. Never run bare
  `murcott` there — outside Murcott's terminals it normally resolves to the
  GNOME Murcott screen reader (`/usr/bin/murcott-shell`) and starts speech on the user's machine.
- Otherwise, use `murcott`.

Below, `MURCOTT` is a placeholder for the executable you resolved. Substitute it before
running anything; do not create a shell variable or run `MURCOTT` literally. This works the
same way in POSIX shells, PowerShell, and cmd.exe.

If the selected executable cannot run, report its exact error and stop. Do not fall through
to another executable, which could silently target a different Murcott build. Exception: on
Windows, when `MURCOTT_CLI_COMMAND` or `MURCOTT_TERMINAL_HANDLE` is set (Murcott supplied the
executable), a sandboxed shell that reports it as not recognized or access denied before
Murcott itself runs cannot read Murcott's install. Re-run that command, and later Murcott commands,
with escalated permissions before giving up.

## Load the version-matched guide before running Murcott commands

```text
MURCOTT skills get murcott-emulator
```

Run `skills get` as shown, without `--json`: `--json` packs the guide into one escaped line.
If your tool cuts the middle out of the guide, read only the missing line range rather than
loading the whole guide again. Prefer `--json` for other commands. Use the selected
executable's `--help` for commands or flags the guide does not cover. A
`runtime_unavailable` error is usually transient while Murcott is busy or restarting: wait a
few seconds and retry the command. Before retrying a command that changes something, check
whether it already took effect, and reuse any request ID the error names. `MURCOTT open` can
bring Murcott's window to the front over the user's work, so never run it to retry a failed
command. Run it only when the user asks, or when Murcott is really not running:
`MURCOTT status --json` reports `result.app.running: false` and no `result.app.restarting`, or every command, `MURCOTT status`
included, still cannot connect after about 30 seconds of retries. If a command fails with
`runtime_access_denied`, your sandbox blocked the connection: re-run it with escalated
permissions, and do not run `MURCOTT open` or restart Murcott. If `skills get` is unknown, explain
that updating Murcott restores the guide; use `--help` for read-only discovery and do not guess
unsupported commands.
