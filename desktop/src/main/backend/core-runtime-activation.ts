import { scheduleRebootRecovery } from '../startup/pty-startup/reboot-recovery'
import type { BackendCoreHost } from './core-runtime'
import type { MurcottdHandle } from '../murcottd/serve-startup/murcottd-start-contract'
import type { BackendCoreProfileShutdown } from './core-profile-shutdown'
import { prepareBackendDaemon } from './core-daemon-startup'
import { prepareWorktreeRemovalsForStore } from '../workspaces/removal/worktree-removal-records-load'
import { worktreeRemovalLifetime } from '../workspaces/removal/worktree-removal-lifetime'
import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import {
  describeMurcottdBindExposure,
  resolveMurcottdBindHost
} from '../../shared/remote-runtime/murcottd-lifecycle/murcottd-bind-address'
import {
  startMurcottdAgentSessionRecordStoreOpen,
  stopMurcottdStructuredAgentSessions
} from '../murcottd/host-lifecycle/murcottd-lifecycle'
import type { BackendServiceCleanup } from './service-composition'
import { closeRemoteServerUpdater } from '../runtime/hosts/management/remote-server-updater'
import { bindMurcottdStopTerminalAdmission } from '../murcottd/host-lifecycle/managed-stop/murcottd-stop-terminal-admission'
import { beginMurcottdIdleExit } from '../murcottd/host-lifecycle/idle-exit/murcottd-managed-idle-exit-host'
import {
  murcottdSchedulersKeepHostBusy,
  startMurcottdSchedulers
} from '../murcottd/host-runtime/murcottd-schedulers'
import {
  changedAiVaultSearchSettings,
  type AiVaultSearchSettings
} from '../../shared/ai-vault/search/ai-vault-search-settings'
import { adoptWslHostLoginEnvironmentLogged } from '../murcottd/host-runtime/murcottd-wsl-host-login-environment'
import { createMurcottdStartupTimingForHost } from '../murcottd/diagnostics/murcottd-startup-timing'
import { restoreMurcottdTerminalAuthority } from '../murcottd/host-runtime/murcottd-restored-terminal-authority'
import { installMurcottdFeatureReadiness } from '../runtime/rpc/startup/murcottd-readiness'
import { isAgentStatusHooksEnabled } from '../../shared/agent-hook-listener/configuration/agent-status-hooks-setting'
import {
  commitMurcottdCandidateWithHealth,
  murcottdCandidateUncommitted
} from '../murcottd/host-lifecycle/murcottd-supervisor-channel'
import { installMurcottdConnectorHost } from '../murcottd/murcottd-murcott-account'
import {
  attachMurcottdRuntimeServices,
  installMurcottdDaemonProviderRelayRoute,
  maintainMurcottdOrchestrationDbAtQuit,
  publishMurcottdRuntimeGraph,
  registerMurcottdRuntimeShutdownSteps,
  repairMurcottdDuplicatePtyPanes,
  startMurcottdHostSearchAndModels,
  startMurcottdManagedRuntimeReleases
} from '../murcottd/host-runtime/murcottd-runtime-attachments'

export async function activateBackendRuntime(
  host: BackendCoreHost,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  profileShutdown: BackendCoreProfileShutdown,
  setObservabilityCleanup: (close: () => Promise<void>) => void
): Promise<Pick<MurcottdHandle, 'readiness'>> {
  const { time: timed, report } = createMurcottdStartupTimingForHost(host.onProgress)
  // Overlap login-shell probing with imports and store startup.
  const loginEnvironment = adoptWslHostLoginEnvironmentLogged()
  const { ready: daemonStartup } = await prepareBackendDaemon(
    loginEnvironment,
    timed,
    registerCleanup
  )
  const { attachSharedRuntimeHostPorts, bindSharedRuntimeAgentHooks, createSharedMurcottRuntime } =
    await import('./shared-runtime-construction')
  const { createMurcottdRuntimeRpcServer } =
    await import('../murcottd/host-runtime/murcottd-runtime-rpc')
  const { registerHeadlessPtyRuntime } = await import('../ipc/pty/register-headless-runtime')
  const { getLocalPtyProvider } = await import('../ipc/pty/provider/registry')
  const { installMurcottdObservability } =
    await import('../murcottd/diagnostics/murcottd-observability')
  setObservabilityCleanup(installMurcottdObservability())
  const { ServeReadinessPublisher } = await import('../server/serve-readiness')
  const { servePublishMode } = await import('../server/serve-pairing-readiness')
  const { buildMurcottdServeReadiness } =
    await import('../murcottd/serve-startup/murcottd-serve-readiness')
  const { createMurcottdProfileStateStartup } =
    await import('../murcottd/profile-state/murcottd-profile-state-startup')
  const { daemonOwnsFreshPersistentPtys, getDaemonProvider } =
    await import('../daemon/providers/lifecycle/daemon-provider-state')
  const { resolveDaemonSessionScrollbackRows } =
    await import('../daemon/sessions/daemon-session-scrollback-window')
  const { collectMurcottdHealth } = await import('../murcottd/diagnostics/murcottd-health')
  const { agentHookServer } = await import('../agent-hooks/server/agent-hook-server')
  await import('../agent-hooks/installation/managed-agent-hook-controls')
  const { installHookStatusSessionTabsRepublish } =
    await import('../agent-hooks/runtime/hook-status-session-tabs-republish')
  const {
    startMurcottdAgentHookServer,
    startMurcottdManagedAgentHooks,
    stopMurcottdAgentListeners
  } = await import('../murcottd/host-runtime/murcottd-managed-agent-hooks')
  const { AgentStatusObservedPaneIdentities, AgentStatusObservedPaneIdentityCapture } =
    await import('../runtime/terminal/identity/agent-status-observed-pane-identity')

  const { disposeWatcherProcessAndWait } =
    await import('../ipc/filesystem/watcher-process/parcel-watcher-process')

  let uninstallHookStatusRepublish = (): void => {}
  let uninstallObservedStatusIdentity = (): void => {}
  // Cleanups run in reverse: RPC, then recovery and watchers, then the final flush; the daemon
  // disconnect, registered above, runs last.
  // Registered first so it runs after every consumer of the orchestration database has stopped: a reclaim
  // commit while one still reads would rebuild its history caches on this thread.
  let returnFreePagesAtStop: (() => Promise<void>) | undefined
  registerCleanup(({ failed }) => (failed ? undefined : returnFreePagesAtStop?.()))
  registerCleanup(() => stopMurcottdAgentListeners(agentHookServer))
  registerCleanup(() => uninstallHookStatusRepublish())
  registerCleanup(() => uninstallObservedStatusIdentity())
  registerCleanup(profileShutdown.finalize)
  registerCleanup(stopMurcottdStructuredAgentSessions)
  registerCleanup(() => disposeWatcherProcessAndWait())
  // An update's download, staging and collection must not outlive the host that started them.
  registerCleanup(closeRemoteServerUpdater)
  const { startMurcottdDesktopPushService } =
    await import('../murcottd/host-runtime/murcottd-desktop-push')

  const runtimeUserDataPath = getAppEnvironment().getPath('userData')
  const { startEventLoopDelayProbe } = await import('../diagnostics/event-loop-delay-probe')
  startEventLoopDelayProbe('murcottd', runtimeUserDataPath)
  await timed('cli-launcher', () => host.prepareCliLauncher()).catch((error: unknown) => {
    console.warn('[murcottd] Could not prepare the profile CLI launcher', error)
  })
  const idleExitStartup = beginMurcottdIdleExit(runtimeUserDataPath)
  const { configureMurcottdSessionScanner } =
    await import('../murcottd/host-runtime/murcottd-session-scanner-idle')
  await configureMurcottdSessionScanner(runtimeUserDataPath)
  // Initialize sealing before Store load unseals protected settings.
  await timed('secret-store', () => host.prepareSecrets(runtimeUserDataPath))
  const { store: profileStore, authority: profileStateAuthority } = await timed('profile', () =>
    createMurcottdProfileStateStartup(runtimeUserDataPath)
  )
  profileShutdown.store = profileStore
  await host.prepareFirstRunEducation?.(profileStore)
  installMurcottdDaemonProviderRelayRoute(daemonStartup, profileStore)
  const { installMurcottdUsageService } =
    await import('../murcottd/host-runtime/murcottd-usage-service')
  const usageClients = installMurcottdUsageService(
    profileStore,
    runtimeUserDataPath,
    registerCleanup
  )
  registerCleanup(() => worktreeRemovalLifetime.close())
  await timed('worktree-removals', () => prepareWorktreeRemovalsForStore(profileStore))
  const observedPaneIdentities = new AgentStatusObservedPaneIdentities()
  const observedStatusCapture = new AgentStatusObservedPaneIdentityCapture(observedPaneIdentities)
  uninstallObservedStatusIdentity = observedStatusCapture.subscribe(agentHookServer)
  const { startMurcottdStats } = await import('../murcottd/host-runtime/murcottd-stats')
  const stats = startMurcottdStats(
    runtimeUserDataPath,
    agentHookServer,
    registerCleanup,
    profileStore
  )
  await startMurcottdAgentHookServer(agentHookServer, {
    env: host.agentHookEnv ?? 'production',
    userDataPath: runtimeUserDataPath,
    endpointNamespace: host.agentHookEndpointNamespace,
    statusHooksEnabled: isAgentStatusHooksEnabled(profileStore.getSettings()),
    holdIngress: murcottdCandidateUncommitted()
  })

  // Reconcile, daemon and runtime all consume this environment.
  await timed('login-env-wait', () => loginEnvironment)
  const managedAgentHooks = startMurcottdManagedAgentHooks(
    profileStore,
    (enabled) => agentHookServer.setStatusHooksEnabled(enabled),
    registerCleanup
  )

  // Boots the chat writer during the daemon wait, after login env; restoration consumes this attempt.
  const { installLegacyJournalRetirementRelay } =
    await import('../native-chat/agent-session-journal/journal-legacy-retirement-relay')
  registerCleanup(installLegacyJournalRetirementRelay())
  const chatJournal = await startMurcottdAgentSessionRecordStoreOpen(profileStore)

  // Install the daemon provider before PTY handlers can route their first call.
  await daemonStartup

  // Runtime constructor callbacks use this index only after it is installed.
  let sessionSearch: { apply(settings: AiVaultSearchSettings): void; dispose(): void } | null = null
  const { murcottdCodexAccountHomes } =
    await import('../murcottd/account-launch/murcottd-codex-account-homes')
  const getSettings = () => profileStore.getSettings()
  const codexAccountHomes = murcottdCodexAccountHomes(getSettings, registerCleanup)

  // Gates open where each phase finishes today; RPC starts after all of them.
  const featureReadiness = installMurcottdFeatureReadiness()
  const { createMurcottdAccountServices } =
    await import('../murcottd/account-launch/murcottd-account-services')
  const accountLaunch = createMurcottdAccountServices({
    store: profileStore,
    setClaudeStatusLineListener: (listener) =>
      agentHookServer.setClaudeStatusLineListener(listener),
    registerCleanup,
    clientCodexHomes: codexAccountHomes
  })
  const { loadAgentSessionClaimSigner } =
    await import('../runtime/agent-session/ownership/agent-session-claim-identity')
  const { createMurcottdPairedEnvironmentOptions } =
    await import('../murcottd/host-runtime/murcottd-paired-environment-options')
  const pairedEnvironments = createMurcottdPairedEnvironmentOptions()
  // A headless host runs its connectors and automations from startup.
  await (await import('../runtime/construction/bot-subsystems-slot')).loadBotSubsystems()
  const getAdditionalCodexHomePaths = (): readonly string[] =>
    codexAccountHomes.listSessionHomes().concat(accountLaunch?.listCodexSessionHomes() ?? [])
  const { runtime } = createSharedMurcottRuntime({
    store: profileStore,
    stats,
    agentSessionClaimSigner: loadAgentSessionClaimSigner(runtimeUserDataPath, runtimeUserDataPath),
    agentHookServer,
    observedPaneIdentities,
    legacyStructuredSessionTabIds: chatJournal.open.legacySessionTabIds,
    accounts: {
      getAdditionalAiVaultCodexHomePaths: getAdditionalCodexHomePaths,
      ...accountLaunch?.runtimeDeps
    },
    pairedEnvironments: pairedEnvironments.runtimeOptions,
    desktopHost: host.desktopTerminal,
    ptyHost: {
      canRecoverPersistentLocalPtys: () => getDaemonProvider() !== null,
      areFreshLocalPtysPersistent: () => daemonOwnsFreshPersistentPtys(),
      headlessTerminalScrollbackRows: resolveDaemonSessionScrollbackRows()
    },
    applySessionSearchSettings: (before, after) => {
      const next = changedAiVaultSearchSettings(before, after)
      if (next) {
        sessionSearch?.apply(next)
      }
    }
  })
  bindMurcottdStopTerminalAdmission(runtime.terminalUpdateAdmission)
  profileShutdown.paneGrids = profileShutdown.paintLedger = runtime
  runtime.beginStructuredAgentSessionStartupOpen(chatJournal.maintenanceAfter, chatJournal.open)
  const relay = await attachMurcottdRuntimeServices({
    runtime,
    store: profileStore,
    userDataPath: runtimeUserDataPath,
    registerCleanup,
    attachAccounts: () => accountLaunch?.attachToRuntime(runtime)
  })
  // Restore prior desktop-pushed account selection before automations or CLI launches.
  const { restoreMurcottdHostAccountLaunchEnv } =
    await import('../murcottd/account-launch/murcottd-host-account-launch-env-store')
  restoreMurcottdHostAccountLaunchEnv(runtime, runtimeUserDataPath)
  featureReadiness.open('accounts')
  sessionSearch = await startMurcottdHostSearchAndModels(profileStore, runtimeUserDataPath)
  featureReadiness.open('sessionSearch')
  await repairMurcottdDuplicatePtyPanes(profileStore, runtime)

  // Status changes must republish session.tabs to paired clients.
  const getRuntime = () => runtime
  uninstallHookStatusRepublish = installHookStatusSessionTabsRepublish(agentHookServer, getRuntime)
  registerCleanup(runtime.attachAgentStatusStore(agentHookServer))
  host.installDesktopAgentStatusPublisher?.(runtime, agentHookServer, registerCleanup)

  // Headless registration threads Store into persistence; account homes prefer client then host selection.
  // WSL has no host selection and keeps the desktop-prepared environment.
  await registerHeadlessPtyRuntime(
    runtime,
    async (target, launchEnv, context) =>
      (await codexAccountHomes.selectLaunchHome(target, launchEnv, context)) ??
      (accountLaunch ? accountLaunch.prepareCodexHome(target, launchEnv, context) : null),
    getSettings,
    accountLaunch?.prepareClaudeAuth,
    profileStore,
    accountLaunch?.prepareCodexSessionResume,
    host.desktopTerminal
  )

  // Recover browser/orchestration authority before clients attach to the runtime graph.
  attachSharedRuntimeHostPorts(runtime, {})

  await restoreMurcottdTerminalAuthority(runtime, timed, featureReadiness, getLocalPtyProvider)

  registerMurcottdRuntimeShutdownSteps(runtime, profileStore, registerCleanup)
  returnFreePagesAtStop = () => maintainMurcottdOrchestrationDbAtQuit(runtime)
  // Recovery establishes terminal/dispatch identities before fencing observations; replay startup statuses into the resume recorder too.
  const hooks = bindSharedRuntimeAgentHooks(
    runtime,
    agentHookServer,
    observedPaneIdentities,
    observedStatusCapture
  )
  registerCleanup(hooks)
  await publishMurcottdRuntimeGraph(runtime)

  const connector = await installMurcottdConnectorHost(runtime, profileStore, registerCleanup)

  const bindHost = resolveMurcottdBindHost(host.options.bind)
  const rpc = createMurcottdRuntimeRpcServer(runtime, runtimeUserDataPath, host.options, bindHost)
  pairedEnvironments.bindRpc(rpc)
  runtime.setAgentSenderPeerKey(() => rpc.getE2EEPublicKey())
  // Stop RPC before cleanup can tear down writers and runtime state.
  registerCleanup(() => rpc.stop())
  await timed('rpc', () => rpc.start())
  // Nothing below may reach a client until a candidate's supervisor has durably committed it.
  const collectHealth = await commitMurcottdCandidateWithHealth(
    () =>
      collectMurcottdHealth(
        getAppEnvironment().getVersion(),
        profileStateAuthority,
        idleExitStartup.previousIdleStop
      ),
    () => ({
      pid: process.pid,
      runtimeId: runtime.getRuntimeId(),
      boundEndpoint: rpc.getWebSocketEndpoint()
    })
  )
  rpc.openCommittedAdmission()
  await agentHookServer.openHeldIngress()
  void scheduleRebootRecovery(runtime, profileStore, agentHookServer, getDaemonProvider())
  worktreeRemovalLifetime.resume(() => runtime.finishInterruptedWorktreeRemovals())
  void import('../workspaces/removal/worktree-trash')
    .then(async ({ collectWorktreeTrashSweepRoots, sweepStaleWorktreeTrash }) =>
      sweepStaleWorktreeTrash(
        await collectWorktreeTrashSweepRoots(profileStore.getRepos(), profileStore.getSettings(), {
          signal: worktreeRemovalLifetime.signal
        }),
        { signal: worktreeRemovalLifetime.signal }
      )
    )
    .catch((error) => {
      console.warn('[worktrees] Failed to sweep leftover worktree directories:', error)
    })
  const { automations } = startMurcottdSchedulers(
    runtime,
    profileStore,
    usageClients,
    registerCleanup
  )
  connector.connect()
  relay.start(rpc)
  startMurcottdDesktopPushService(runtime, rpc)
  console.error(`[murcottd] ${describeMurcottdBindExposure(bindHost)}`)

  const readiness = await buildMurcottdServeReadiness({
    options: host.options,
    runtimeId: runtime.getRuntimeId(),
    rpc,
    collectHealth
  })

  await new ServeReadinessPublisher().publish(readiness, servePublishMode(host.options))
  // Background chat-journal maintenance, CI-line watches and runtime release reclaim start once this host is serving.
  chatJournal.serving(runtime)
  await startMurcottdManagedRuntimeReleases(runtime)
  report()
  managedAgentHooks.readinessPublished()

  await idleExitStartup.start({
    rpc,
    agentStates: () => agentHookServer.getStatusSnapshot(),
    hasStagedMigration: () => profileStore.hasStagedMurcottdMigrationCatalog(),
    automationsBusy: () => murcottdSchedulersKeepHostBusy(runtime, profileStore),
    emulatorsBusy: async () =>
      (await runtime.getEmulatorBridge()?.hasLiveManagedSessions()) ?? false,
    registerCleanup
  })
  host.exposeRuntime?.(runtime, profileStore, { stats, automations, getAdditionalCodexHomePaths })
  return { readiness }
}
