import type { MurcottRuntimeService } from '../../runtime/murcott-runtime'
import type { BackendServiceCleanup } from '../../backend/service-composition'
import type { Store } from '../../persistence/loading-store/store'
import type { MurcottdRelay } from '../murcottd-relay'
import type { AiVaultSearchSettings } from '../../../shared/ai-vault/search/ai-vault-search-settings'
import { LOCAL_EXECUTION_HOST_ID } from '../../../shared/execution-host/execution-host'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { installMurcottdRelayAndAccount } from '../murcottd-murcott-account'
import { installHostDaemonProviderRelayRoute } from '../../provider-relay/host-daemon-provider-relay-route'
import { admitMurcottdProviderRelaySpawn } from '../host-lifecycle/managed-stop/murcottd-stop-terminal-admission'
import { persistLocalQuitResumeRecords } from '../../runtime/terminal/stop/persist-local-quit-resume-records'

/** Before the chat journal opens, so chats kept by the daemon across an murcottd restart reattach. */
export function installMurcottdDaemonProviderRelayRoute(
  daemonStartup: Promise<unknown>,
  store: Pick<Store, 'getSettings' | 'getBots'>
): boolean {
  return installHostDaemonProviderRelayRoute({
    daemonReady: () => daemonStartup,
    appVersion: getAppEnvironment().getVersion(),
    settings: () => store.getSettings(),
    bots: () => store.getBots(),
    admitSpawn: admitMurcottdProviderRelaySpawn
  })
}

/** Wires store-backed runtime services that murcottd owns once the runtime is constructed. */
export async function attachMurcottdRuntimeServices(args: {
  runtime: MurcottRuntimeService
  store: Store
  userDataPath: string
  registerCleanup: (cleanup: BackendServiceCleanup) => void
  attachAccounts: () => void
}): Promise<MurcottdRelay> {
  const { runtime, store, userDataPath, registerCleanup } = args
  // Agent detection answers RPC before release reclaim, and must count Murcott's copies then too.
  const { provideManagedAgentDetection } =
    await import('../../runtime/rpc/methods/host-management/managed-copy-detection')
  provideManagedAgentDetection()

  const { installFirstWorkRenameHookSubscription } =
    await import('../../agent-hooks/first-work/first-work-rename-hook-subscription')
  const { firstWorkRenameDeps } =
    await import('../../agent-hooks/first-work/first-work-rename-runtime')
  registerCleanup(installFirstWorkRenameHookSubscription(firstWorkRenameDeps(store, runtime)))
  const { installAgentTurnWorktreeActivity } =
    await import('../../agent-hooks/runtime/agent-turn-worktree-activity')
  registerCleanup(installAgentTurnWorktreeActivity())

  args.attachAccounts()
  // Desktop starts these with its window; without them Folder projects with a .git never upgrade here (#59360).
  const { setRepoRemoteClientNotifier } = await import('../../ipc/repos/repos-changed-notification')
  setRepoRemoteClientNotifier(runtime)
  const { startLazyFolderRepoGitUpgradeWatch, stopLazyFolderRepoGitUpgradeWatch } =
    await import('../../ipc/worktrees/listing/lazy-folder-repo-git-upgrade')
  startLazyFolderRepoGitUpgradeWatch(store, null)
  registerCleanup(stopLazyFolderRepoGitUpgradeWatch)
  const { wireGitHubIssueLinkTitleFill } =
    await import('../../github/workspace-links/github-issue-link-title-wiring')
  registerCleanup(wireGitHubIssueLinkTitleFill(store, runtime))
  // No renderer writes this host's PR cache; served reads fill it for worktree.ps and cleanup (#50758).
  const { installHostPRCache } =
    await import('../../github/pull-requests/refresh/host-pr-cache-backfill')
  installHostPRCache(store, runtime)
  const { installMurcottdEmulatorBridge } = await import('./murcottd-emulator-bridge')
  installMurcottdEmulatorBridge(runtime, registerCleanup)
  const relay = await installMurcottdRelayAndAccount(runtime, registerCleanup)
  const { configureSharedCloudServices } = await import('../../backend/shared-runtime-construction')
  configureSharedCloudServices(runtime, {
    userDataPath,
    isPackaged: getAppEnvironment().isPackaged(),
    getSettings: () => store.getSettings()
  })
  // Agents here set Google up through a paired desktop's browser or this host's engine; their key and secret stay here.
  const { installGoogleSetupHostWatch } = await import('../../google/google-setup-host-watch')
  const { runtimeBrowserEngineWorktreeIdForTab } =
    await import('../../runtime/browser/installation/runtime-browser-commands-factory')
  registerCleanup(
    installGoogleSetupHostWatch(runtime, {
      getWorktreeIdForTab: runtimeBrowserEngineWorktreeIdForTab,
      engineDownloadsDir: () => getAppEnvironment().getPath('downloads')
    })
  )
  // A headless host dials its own paired servers; one removed by `murcott-shell environment rm` must stop.
  const { watchRemovedRuntimeEnvironmentTransports } =
    await import('../../ipc/runtime-environments/catalog/runtime-environment-removed-transports')
  registerCleanup(watchRemovedRuntimeEnvironmentTransports(userDataPath))
  return relay
}

/** Starts session search plus the rule and speech services paired clients read through this host. */
export async function startMurcottdHostSearchAndModels(
  store: Store,
  userDataPath: string
): Promise<{ apply(settings: AiVaultSearchSettings): void; dispose(): void } | null> {
  const { installMurcottdSessionSearchService } = await import('./murcottd-session-search')
  const { sessionSearchScopeCatalogFromStore } =
    await import('../../ai-vault-search/scope/session-search-store-scope-catalog')
  const sessionSearch = await installMurcottdSessionSearchService({
    userDataPath,
    getSettings: () => store.getSettings(),
    // Workspace/Project scopes resolve through this host's own registrations, read per search.
    getScopeCatalog: () => sessionSearchScopeCatalogFromStore(store, LOCAL_EXECUTION_HOST_ID)
  })
  getAppEnvironment().onWillQuit(() => sessionSearch?.dispose())

  const { startAgentStateRulesLiveUpdates } =
    await import('../../runtime/agent-state-rules/agent-state-rules-live-update')
  startAgentStateRulesLiveUpdates(store, (rules) =>
    console.info(`[murcottd] agent state rules ${rules.version} (${rules.source})`)
  )
  // Paired phones dictate through this host; keep its model loaded the same way the desktop does.
  const { startSpeechModelWarmup } = await import('../../speech/speech-model-warmup')
  startSpeechModelWarmup(store)
  return sessionSearch
}

export async function repairMurcottdDuplicatePtyPanes(
  store: Store,
  runtime: MurcottRuntimeService
): Promise<void> {
  const { repairDuplicatePtyPanesOnStart } =
    await import('../../runtime/terminal/identity/moved-pane-owner-rekey')
  // Wait behind earlier writes and persist repair before reconciliation/RPC admission.
  await repairDuplicatePtyPanesOnStart(store, runtime)
}

/** First RPC clients must see a fully published graph. */
export async function publishMurcottdRuntimeGraph(runtime: MurcottRuntimeService): Promise<void> {
  const { publishHeadlessRuntimeGraph } =
    await import('../../runtime/session-graph/headless-runtime-graph')
  publishHeadlessRuntimeGraph(runtime)
  // Only the runtime can identify running shells and install deferred migrated history.
  void runtime.installPendingMurcottdMigrationShellHistory().catch((error: unknown) => {
    console.error('[murcottd-migration] installing pending shell history failed:', error)
  })
}

export async function startMurcottdManagedRuntimeReleases(
  runtime: MurcottRuntimeService
): Promise<void> {
  const { reclaimManagedRuntimeReleasesAtLaunch, startManagedRuntimeAutoUpdates } =
    await import('../../runtime/rpc/methods/host-management/managed-runtime-install')
  reclaimManagedRuntimeReleasesAtLaunch(runtime)
  startManagedRuntimeAutoUpdates()
}

export async function maintainMurcottdOrchestrationDbAtQuit(
  runtime: MurcottRuntimeService
): Promise<void> {
  const { maintainOrchestrationDbAtQuit } =
    await import('../../runtime/orchestration/db/maintenance/orchestration-db-incremental-conversion')
  await maintainOrchestrationDbAtQuit(runtime, { convert: false })
}

export function registerMurcottdRuntimeShutdownSteps(
  runtime: MurcottRuntimeService,
  store: Store,
  registerCleanup: (cleanup: BackendServiceCleanup) => void
): void {
  // Run after RPC stops and before final profile flush; capture live agent resume records for restarts.
  registerCleanup(() => persistLocalQuitResumeRecords(runtime, store))
  // Run after RPC stops; later dismissal records save synchronously until exit.
  registerCleanup(() => runtime.closeNotificationDismissals())
  // Stop recovery retries before final profile flush.
  registerCleanup(() => runtime.stopRestoredMailRedrive())
  registerCleanup(() => runtime.stopLegacyWorkerTerminalRecovery())
}
