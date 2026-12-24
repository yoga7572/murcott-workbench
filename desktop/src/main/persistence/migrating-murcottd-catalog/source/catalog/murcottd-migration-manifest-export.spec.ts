import { describe, expect, it } from 'vitest'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'
import { MURCOTTD_MIGRATION_BLOB_KIND_CONTRACTS } from '../../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'
import { serializeMurcottdMigrationAutomationRunHistory } from '../../../../../shared/murcottd-migration/murcottd-migration-automation-run-history'
import type { MurcottdMigrationDormantStatePayload } from '../../../../../shared/murcottd-migration/murcottd-migration-manifest'
import { exportMurcottdMigrationManifest } from './murcottd-migration-manifest-export'

function runWithError(error: string): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'automation-1',
    title: 'Nightly',
    scheduledFor: 1_000,
    status: 'dispatch_failed',
    trigger: 'scheduled',
    workspaceId: null,
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error,
    startedAt: 1_000,
    dispatchedAt: null,
    createdAt: 1_000
  }
}

function exportWithRunHistoryBytes(historyBytes: number) {
  const baseline = Buffer.byteLength(
    serializeMurcottdMigrationAutomationRunHistory([runWithError('')])
  )
  const dormantState: MurcottdMigrationDormantStatePayload = {
    version: 1,
    worktreeMeta: [],
    worktreeLineage: [],
    workspaceLineage: [],
    sparsePresets: [],
    retiredWorktreeNames: [],
    retiredWorktreeNamespaces: [],
    automationRuns: [runWithError('x'.repeat(historyBytes - baseline))]
  }
  return exportMurcottdMigrationManifest(
    {
      getRepos: () => [],
      getProjectGroups: () => [],
      getFolderWorkspaces: () => [],
      collectMurcottdMigrationSourceDormantState: () => dormantState
    },
    { id: 'ssh-1', label: 'Host', host: 'host.example.com', port: 22, username: 'deploy' }
  )
}

describe('exportMurcottdMigrationManifest run history cap', () => {
  it('never prints a history just over the cap as equal to it', () => {
    const maxBytes = MURCOTTD_MIGRATION_BLOB_KIND_CONTRACTS['automation-run-history'].maxBytes
    expect(() => exportWithRunHistoryBytes(maxBytes + 10 * 1024)).toThrow(
      '(64.1 MB, limit 64.0 MB)'
    )
  })
})
