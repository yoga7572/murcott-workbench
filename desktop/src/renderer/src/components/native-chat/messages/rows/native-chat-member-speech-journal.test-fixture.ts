import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'

type Body = AgentJournalRenderItem['body']

export const says = (text: string): Body => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})

export const runs = (command: string): Body => ({
  kind: 'tool-call',
  name: 'Bash',
  input: { command },
  state: 'completed',
  output: { head: 'done', byteLength: 4, digest: 'd', truncated: false }
})

/** One turn as the host's journal keeps it: the prompt, its record, then what the member did. */
export function memberTurn(
  steps: readonly Body[],
  state: 'running' | 'completed',
  turnId = 'turn'
): AgentJournalRenderItem[] {
  const ask = `${turnId}-ask`
  const bodies: [string, Body][] = [
    [ask, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check the build' }] }],
    [
      turnId,
      {
        kind: 'turn',
        turnId,
        state,
        startedAt: 1_000,
        userItemId: ask,
        ...(state === 'completed' ? { completedAt: 4_000, outcome: 'success' as const } : {})
      } as Body
    ],
    ...steps.map((body, index): [string, Body] => [`${turnId}-step-${index}`, body])
  ]
  return bodies.map(([itemId, body], index) => ({
    itemId,
    revision: 1,
    body,
    sequence: index + 1,
    observedAt: index + 1,
    turnScope: { kind: 'turn', turnItemId: turnId }
  }))
}

export const LONG_REPLY = [
  'The build passes now. The cache key left out the lockfile, so an old install was reused whenever only a dependency changed.',
  '```ts\nexport const cacheKey = (platform: string, lockfile: string, nodeVersion: string, packageManager: string): string => [platform, nodeVersion, packageManager, hash(lockfile)].join("-")\n```',
  '| Step | Before | After | Runner | Cache key | Notes | Restored by |\n| --- | --- | --- | --- | --- | --- | --- |\n| install | 3m 12s | 24s | macos-15-arm64 | darwin-24-pnpm-6f1a90c2b7 | restored_from_the_lockfile_hash | setup_node_cache_restore_step |\n| typecheck | 1m 05s | 1m 02s | macos-15-arm64 | darwin-24-tsc-19c0aa3e51 | incremental_build_info_kept | typescript_build_info_artifact |',
  'Nothing else changed.'
].join('\n\n')
