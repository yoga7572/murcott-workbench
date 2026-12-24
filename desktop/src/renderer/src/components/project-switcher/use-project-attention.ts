import { useMemo } from 'react'
import { useLineageSlotSummary } from '@/components/sidebar/workspace-card/slots/worktree-card-slot-rollup'
import { useHostScopedWorktreeActivityStatuses } from '@/components/sidebar/workspace-card/activity/use-worktree-activity-statuses'
import { getWorktreeExecutionHostId } from '../../../../shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { SwitcherProject } from './switcher-projects'

export type ProjectAttention = 'waiting' | 'finished' | null

/** What the sidebar's cards say about this project's workspaces; nothing is worked out here. */
export function useProjectAttention({ repo, workspaces }: SwitcherProject): ProjectAttention {
  const identities = useMemo(() => workspaces.map(getWorktreeHostIdentity), [workspaces])
  const refs = useMemo(
    () => workspaces.map((row) => ({ id: row.id, hostId: getWorktreeExecutionHostId(row, repo) })),
    [repo, workspaces]
  )
  const { exceptions } = useLineageSlotSummary(identities, true)
  // A card's lane also knows a prompt only the terminal's title reports.
  const statuses = useHostScopedWorktreeActivityStatuses(refs)
  if (
    exceptions.some(({ kind }) => kind === 'needs') ||
    [...statuses.values()].includes('permission')
  ) {
    return 'waiting'
  }
  return exceptions.some(({ kind }) => kind === 'unread') ? 'finished' : null
}
