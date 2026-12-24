import type { CommandSpec } from '../discovery/command-spec'
import { CLI_GLOBAL_FLAGS as GLOBAL_FLAGS } from '../../shared/cli/cli-argument-boundary'

export const AGENT_CONVERSATION_COMMAND_SPECS: CommandSpec[] = [
  {
    path: ['agent', 'list'],
    summary: 'List agents, chats and terminals, with their Murcott session IDs',
    usage: 'murcott-shell agent list [--worktree <selector>] [--state <state>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'worktree', 'state'],
    notes: [
      "Lists agents in this Murcott host's workspaces: chats and terminal agents alike, each with its `murcott_session_id:` ID. A terminal agent shows no ID until it first reports to Murcott.",
      'A chat keeps its ID across /clear; a terminal agent gets a new one when /clear starts a new conversation.',
      '--state keeps agents in one state: working, blocked, waiting or done. blocked and waiting both mean the agent needs a person; which one appears depends on the agent, so check both.',
      'To see which agent CLIs are installed and can be launched, use `murcott-shell agent installed`.',
      'Agents on other hosts are not listed here; the output names those hosts and the `--environment` that lists them.',
      'A finished terminal agent stays listed as done while asleep, even after Murcott restarts, unless it was reopened and slept again before doing anything new. An agent put to sleep mid-turn is not listed. After reopening, a terminal agent reappears only once it reports to Murcott (for Codex, on its next turn). `murcott-shell agent read <id>` still reads it, except a sleeping WSL agent on Windows.'
    ],
    examples: [
      'murcott-shell agent list --json',
      'murcott-shell agent list --worktree active --state working'
    ]
  },
  {
    path: ['agent', 'show'],
    summary: 'Show where an agent is, by its Murcott session ID',
    usage: 'murcott-shell agent show <id> [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id'],
    positionalArgs: ['id'],
    notes: [
      '<id> is the `murcott_session_id:` ID from `murcott-shell agent list` or Copy Murcott Session ID.',
      'An agent resumed in two panes shows both; one that is closed shows none. A listed sleeping terminal agent shows its last state and where it wakes when its workspace is reopened.'
    ],
    examples: [
      'murcott-shell agent show murcott_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --json'
    ]
  },
  {
    path: ['agent', 'read'],
    summary: 'Read what an agent said, by its Murcott session ID',
    usage: 'murcott-shell agent read <id> [--limit <n>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'limit'],
    positionalArgs: ['id'],
    notes: [
      "Reads the conversation, not a terminal screen: a chat's history, or a terminal agent's own transcript. The agent need not be running, and reading never starts it.",
      '--limit is the number of newest entries (default 20, at most 100).',
      'The output can start with a state for the latest turn this history records: `working` means it shows an unfinished turn, so its reply may not be there yet. A terminal agent that exited mid-turn may keep reading `working`; check `murcott-shell agent show`. No state means unknown, never done. `murcott-shell agent list` and `show` report the last state known to Murcott, which may differ.',
      'A terminal agent can be read while Murcott knows where its transcript is: while it is open, or asleep in a workspace. On Windows, a sleeping agent that ran in WSL can be read once its tab is reopened.'
    ],
    examples: [
      'murcott-shell agent read murcott_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --limit 10',
      'murcott-shell agent read murcott_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 --json'
    ]
  },
  {
    path: ['agent', 'send'],
    summary: 'Send a message to a chat agent, by its Murcott session ID',
    usage: 'murcott-shell agent send <id> <text> [--now] [--retry-request <id>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'id', 'text', 'now', 'retry-request'],
    booleanFlags: ['now'],
    positionalArgs: ['id', 'text'],
    notes: [
      'Sends <text> to the chat <id> names, on the host it runs on; add `--environment <host>` for a chat on a paired host. Terminal agents are refused; message one with `murcott-shell orchestration send` to its terminal handle, which `murcott-shell agent show` lists.',
      "A busy chat queues the message behind its current turn, as a person's message would; --now steers the running turn instead.",
      '"Accepted" means the chat took the message, not that the agent read or answered it. Follow it with `murcott-shell agent wait <request-id>`.',
      'If the reply is lost, rerun the exact command with `--retry-request <request-id>`: it only replays the earlier send, never sends twice, and refuses when the host no longer has its receipt. Replay is available while the host still retains the receipt (normally up to about 30 days), only on the same host and from the same caller.'
    ],
    examples: [
      'murcott-shell agent send murcott_session_id:3540ecf3-47c3-4876-b825-81bf5d6b3595 "Run the tests again" --json'
    ]
  },
  {
    path: ['agent', 'wait'],
    summary: 'Wait for the turn that took an `agent send` message to end',
    usage: 'murcott-shell agent wait <request-id> [--timeout <seconds>] [--json]',
    allowedFlags: [...GLOBAL_FLAGS, 'request-id', 'timeout'],
    positionalArgs: ['request-id'],
    notes: [
      '<request-id> is the one `murcott-shell agent send` printed. Run it against the same host as the send (the same `--environment`).',
      "done: the turn that took the message ended, with its outcome; only success means it answered. shared: the message joined a turn another message opened. timed_out: still queued or running when --timeout ran out (default 60, at most 600). unproven: Murcott can't tell which turn handled it, or the host no longer keeps the send's receipt. fenced: the chat's conversation was replaced. refused: the agent refused it before any turn.",
      'Exits 0 only for done; 2 for timed_out; 1 otherwise. Read the reply with `murcott-shell agent read <id>`.'
    ],
    examples: ['murcott-shell agent wait 0d6f3f0e-6b0d-4b8e-9d4c-3f2a1b0c9d8e --timeout 300 --json']
  }
]
