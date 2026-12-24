import { useEffect } from 'react'
import type { GitUpstreamStatus } from '../../../../../../shared/git/status/git-status-types'
import type { SourceControlWorktreeOperationState } from '../panel/use-worktree-operation-state'
import type { MurcottRebaseMarker } from '../panel/worktree-operation-store'
import { murcottRebaseMarkerIsRetired, murcottRebaseMarkerMatches } from './murcott-rebase-marker'

/** After Murcott's own rebase, hide Pull/Sync/FF/Push while the branch still diverges from the same tip. */
export function useMurcottRebaseMarker({
  branchName,
  operationStore,
  murcottRebase,
  remoteStatus
}: {
  branchName: string
  operationStore: SourceControlWorktreeOperationState['operationStore']
  murcottRebase: MurcottRebaseMarker | null
  remoteStatus: GitUpstreamStatus | undefined
}): boolean {
  const applies =
    murcottRebase !== null && murcottRebaseMarkerMatches(murcottRebase, branchName, remoteStatus)
  const retired =
    murcottRebase !== null && murcottRebaseMarkerIsRetired(murcottRebase, branchName, remoteStatus)
  // Readings right after the rebase are still pre-rebase ones; only a seen match arms mismatch retirement.
  const promote = applies && murcottRebase?.state === 'done'
  const matchedBehind = remoteStatus?.behind
  useEffect(() => {
    const current = operationStore.getState().murcottRebase
    if (retired) {
      operationStore.setState({ murcottRebase: null })
    } else if (promote && current) {
      operationStore.setState({
        murcottRebase: { ...current, state: 'active', behind: matchedBehind }
      })
    }
  }, [matchedBehind, operationStore, promote, retired])
  return applies && !retired
}
