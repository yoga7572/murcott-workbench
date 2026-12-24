import { scopeHooksToRepoKind } from '../../../shared/folder-workspaces/folder-workspace-hooks'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationDispatchResult } from '../../../shared/automations/history/automation-run'
import type { Repo } from '../../../shared/repository/repo-types'
import { getSetupTrustContent } from '../../../shared/workspace-setup/hooks/murcott-hook-setup-config'
import {
  checkCreatedWorktreeSetupTrust,
  hashMurcottHookTrustContent,
  sharedSetupLacksApproval
} from '../../workspace-hooks/created-worktree-setup-trust'
import { readUnattendedSetupTrustContext } from '../../workspace-hooks/effective-hook-config'
import { loadHooksAsync } from '../../workspace-hooks/hooks'
import type { MurcottRuntimeService } from '../../runtime/murcott-runtime'

/**
 * Report on the run when its new workspace's setup was skipped because the branch's setup differs
 * from what was approved for the automation or lacks host trust; nobody is there to see a prompt.
 */
export async function automationRunSetupSkip(
  runtime: Pick<
    MurcottRuntimeService,
    'showManagedWorktree' | 'getCommittedTrustedMurcottHooks' | 'getUIState' | 'listRepos'
  >,
  automation: Pick<Automation, 'workspaceMode' | 'setupDecision' | 'setupTrustHash'>,
  repo: Repo,
  workspaceId: string
): Promise<Pick<AutomationDispatchResult, 'setupSkippedReason' | 'setupSkippedContent'>> {
  if (automation.workspaceMode !== 'new_per_run') {
    return {}
  }
  try {
    const worktree = await runtime.showManagedWorktree(`id:${workspaceId}`)
    const yamlHooks = scopeHooksToRepoKind(repo, await loadHooksAsync(worktree.path))
    if (automation.setupTrustHash) {
      const mismatch = checkCreatedWorktreeSetupTrust(repo, yamlHooks, automation.setupDecision, {
        approvedSetupHash: automation.setupTrustHash
      })
      return mismatch ? { setupSkippedReason: 'setup-changed', setupSkippedContent: mismatch } : {}
    }
    if (
      automation.setupDecision === 'run' &&
      sharedSetupLacksApproval(
        repo,
        yamlHooks,
        automation.setupDecision,
        {},
        readUnattendedSetupTrustContext(runtime)
      )
    ) {
      const scriptContent = getSetupTrustContent(yamlHooks)
      if (scriptContent) {
        return {
          setupSkippedReason: 'setup-changed',
          setupSkippedContent: {
            contentHash: hashMurcottHookTrustContent(scriptContent),
            scriptContent
          }
        }
      }
    }
    return {}
  } catch {
    // Reporting only; the run itself already started.
    return {}
  }
}
