import { MURCOTTD_MIGRATION_BLOB_KIND_CONTRACTS } from '../../../../shared/murcottd-migration/murcottd-migration-blob-transfer'
import type { MurcottdMigrationManifest } from '../../../../shared/murcottd-migration/murcottd-migration-manifest'
import type { PersistedState } from '../../../../shared/murcott-profiles/persisted-state-types'
import { resolveTerminalWorkspacePath } from '../../../../shared/shell/launch/terminal-startup-cwd'
import { parsePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import { getDaemonHistoryDir } from '../../../daemon/launch/daemon-launch-paths'
import { getHistoryRoot } from '../../../pty/history/terminal-history-paths'
import type { StoreRuntimeState } from '../../loading-store/store-runtime-state'
import {
  findMurcottdMigrationImportReceipt,
  isMurcottdMigrationCommitDurable
} from '../catalog-commit/murcottd-catalog-receipt-ledger'
import {
  installMurcottdMigrationReceivedBlobs,
  installMurcottdMigrationReceivedTerminalHistory,
  type MurcottdMigrationBlobInstall
} from './murcottd-migration-blob-installers'
import { listMurcottdMigrationReceivedBlobNames } from './murcottd-migration-blob-staging'
import {
  murcottdMigrationStagingKey,
  type MurcottdMigrationRequestIdentity
} from './murcottd-migration-staged-file'

type MurcottdMigrationBlobInstallRuntime = Pick<
  StoreRuntimeState,
  | 'state'
  | 'murcottdMigrationBlobRoot'
  | 'murcottdTerminalRestoreHints'
  | 'paneShellPath'
  | 'deferredShellHistoryWorktreeIds'
  | 'writeGeneration'
  | 'lastDurableWriteGeneration'
  | 'murcottdMigrationCommitWriteGenerations'
>

type ClockOptions = { now?: () => Date }
type InstallOptions = ClockOptions & {
  /** Defer history installation while shells run in its worktree. */
  worktreeHasLiveShells?: (worktreeId: string) => boolean
}

const murcottdMigrationBlobInstallContext = Symbol('MurcottdMigrationBlobInstallPersistence')
type MurcottdMigrationBlobInstallContext = {
  runtime: MurcottdMigrationBlobInstallRuntime
  /** One terminal-history install at a time, so two never race on a blob; it never rejects. */
  terminalHistoryInstalls: Promise<void>
  /** Migrations queued but not started: a repeated trigger (state polls) adds no second install. */
  queuedTerminalHistory: Set<string>
}

export class MurcottdMigrationBlobInstallPersistence {
  readonly [murcottdMigrationBlobInstallContext]: MurcottdMigrationBlobInstallContext

  constructor(runtime: MurcottdMigrationBlobInstallRuntime) {
    this[murcottdMigrationBlobInstallContext] = {
      runtime,
      terminalHistoryInstalls: Promise.resolve(),
      queuedTerminalHistory: new Set()
    }
  }

  /** Settles once every terminal-history install queued so far has finished or failed. */
  whenMurcottdMigrationTerminalHistoryInstalled(): Promise<void> {
    return this[murcottdMigrationBlobInstallContext].terminalHistoryInstalls
  }

  /** Wait for durable commit or a restart could lose both the catalog and its consumed blobs. */
  installMurcottdMigrationReceivedBlobs(
    manifest: MurcottdMigrationManifest,
    options: InstallOptions = {}
  ): void {
    const receipt = findMurcottdMigrationImportReceipt(
      this[murcottdMigrationBlobInstallContext].runtime.state,
      manifest
    )
    if (receipt?.manifestSha256 !== manifest.manifestSha256) {
      return
    }
    installCommitted(this[murcottdMigrationBlobInstallContext], manifest, options)
  }

  /** Recover interrupted installs; disk-loaded receipts already prove durability. */
  installPendingMurcottdMigrationReceivedBlobs(options: InstallOptions = {}): void {
    const context = this[murcottdMigrationBlobInstallContext]
    const { runtime } = context
    for (const receipt of [
      ...(runtime.state.murcottdMigrationImportReceipts ?? []),
      ...(runtime.state.murcottdMigrationEvictedReceipts ?? [])
    ]) {
      try {
        installCommitted(context, receipt, options)
      } catch (error) {
        console.error(
          `[murcottd-migration] installing received blobs for ${receipt.migrationId} failed:`,
          error
        )
      }
    }
  }

  /** Only the runtime installs pending shell history. */
  hasPendingMurcottdMigrationShellHistory(): boolean {
    const { runtime } = this[murcottdMigrationBlobInstallContext]
    return [
      ...(runtime.state.murcottdMigrationImportReceipts ?? []),
      ...(runtime.state.murcottdMigrationEvictedReceipts ?? [])
    ].some((receipt) =>
      listMurcottdMigrationReceivedBlobNames(
        runtime.murcottdMigrationBlobRoot,
        receipt,
        'shell-history'
      ).some((key) => MURCOTTD_MIGRATION_BLOB_KIND_CONTRACTS['shell-history'].key.test(key))
    )
  }

  installDeferredMurcottdMigrationShellHistory(
    worktreeId: string,
    options: InstallOptions = {}
  ): void {
    const { runtime } = this[murcottdMigrationBlobInstallContext]
    if (runtime.deferredShellHistoryWorktreeIds.has(worktreeId)) {
      this.installPendingMurcottdMigrationReceivedBlobs(options)
    }
  }

  /** Read without consuming. */
  peekMurcottdMigrationTerminalRestoreHint(
    paneKey: string,
    worktreeId: string,
    options: ClockOptions = {}
  ): string | null {
    return this[murcottdMigrationBlobInstallContext].runtime.murcottdTerminalRestoreHints.peek(
      paneKey,
      worktreeId,
      clock(options)
    )
  }

  /** Consume after spawn, even if it used a different cwd. */
  consumeMurcottdMigrationTerminalRestoreHint(paneKey: string, options: ClockOptions = {}): void {
    this[murcottdMigrationBlobInstallContext].runtime.murcottdTerminalRestoreHints.consume(
      paneKey,
      clock(options)
    )
  }
}

function installCommitted(
  context: MurcottdMigrationBlobInstallContext,
  migration: MurcottdMigrationRequestIdentity,
  options: InstallOptions
): void {
  if (!isMurcottdMigrationCommitDurable(context.runtime, migration)) {
    return
  }
  const install = blobInstall(context.runtime, migration, options)
  queueTerminalHistoryInstall(context, install)
  installMurcottdMigrationReceivedBlobs(install)
}

function queueTerminalHistoryInstall(
  context: MurcottdMigrationBlobInstallContext,
  install: MurcottdMigrationBlobInstall
): void {
  const key = murcottdMigrationStagingKey(install.migration)
  if (context.queuedTerminalHistory.has(key)) {
    return
  }
  context.queuedTerminalHistory.add(key)
  context.terminalHistoryInstalls = context.terminalHistoryInstalls.then(async () => {
    context.queuedTerminalHistory.delete(key)
    try {
      await installMurcottdMigrationReceivedTerminalHistory(install)
    } catch (error) {
      console.error(
        `[murcottd-migration] installing terminal history for ${install.migration.migrationId} failed:`,
        error
      )
    }
  })
}

function blobInstall(
  runtime: MurcottdMigrationBlobInstallRuntime,
  migration: MurcottdMigrationRequestIdentity,
  options: InstallOptions
): MurcottdMigrationBlobInstall {
  return {
    migration,
    root: runtime.murcottdMigrationBlobRoot,
    terminalRestoreHints: runtime.murcottdTerminalRestoreHints,
    shellHistoryRoot: getHistoryRoot(),
    terminalHistoryRoot: getDaemonHistoryDir(),
    paneShellPath: () => runtime.paneShellPath(runtime.state.settings?.terminalDefaultShell),
    worktreeHasLiveShells: options.worktreeHasLiveShells,
    deferredShellHistoryWorktreeIds: runtime.deferredShellHistoryWorktreeIds,
    paneWorktreeId: (paneKey) => findPaneWorktreeId(runtime.state, paneKey),
    workspacePath: (worktreeId) => findWorkspacePath(runtime.state, worktreeId),
    now: clock(options)
  }
}

function clock(options: ClockOptions): number {
  return (options.now ?? (() => new Date()))().getTime()
}

// Same root a new terminal in this workspace opens at.
function findWorkspacePath(state: PersistedState, worktreeId: string): string | null {
  return resolveTerminalWorkspacePath(
    worktreeId,
    (id) => state.folderWorkspaces.find((folder) => folder.id === id)?.folderPath
  )
}

// The commit merged the moved session in with its worktree ids unchanged.
function findPaneWorktreeId(state: PersistedState, paneKey: string): string | null {
  const tabId = parsePaneKey(paneKey)?.tabId
  if (!tabId) {
    return null
  }
  const sessions = [state.workspaceSession, ...Object.values(state.workspaceSessionsByHostId ?? {})]
  for (const session of sessions) {
    for (const [worktreeId, tabs] of Object.entries(session?.tabsByWorktree ?? {})) {
      if (tabs.some((tab) => tab.id === tabId)) {
        return worktreeId
      }
    }
  }
  return null
}
