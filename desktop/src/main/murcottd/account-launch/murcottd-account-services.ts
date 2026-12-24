import type { Store } from '../../persistence/loading-store/store'
import type { MurcottRuntimeService } from '../../runtime/murcott-runtime'
import type {
  GetSelectedCodexHomePath,
  PrepareClaudeAuth,
  PrepareCodexSessionResume
} from '../../ipc/pty/host-env/types'
import type {
  AiVaultPrepareSessionResumeArgs,
  AiVaultPrepareSessionResumeResult
} from '../../../shared/ai-vault/resume/ai-vault-resume-preparation'
import type { ClaudeStatusLineRateLimits } from '../../../shared/agent-usage/rate-limits/claude-statusline-rate-limits'
import { resolveTuiAgentLaunchEnv } from '../../../shared/agent-launch/choices/tui-agent-launch-defaults'
import { createProviderAccountServices } from '../../providers/accounts/provider-account-services'
import { createCodexRuntimeHomeLaunchPreparation } from '../../codex/configuration/homes/codex-runtime-home-launch-preparation'
import { createCodexSessionResumeLaunchPreparation } from '../../codex/history/resume/codex-session-resume-launch-preparation'
import { prepareCodexAiVaultSessionResume } from '../../codex/history/resume/codex-ai-vault-session-resume'
import { resolveHostCodexSessionSourceHome } from '../../codex/history/rollouts/codex-session-source-home'
import { resolveHostAgentBaseEnvironment } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import { isWslHostMurcottdProcess } from '../../wsl/filesystem/wsl-guest-windows-drive-path'
import type { BackendServiceCleanup } from '../../backend/service-composition'

type StructuredLaunchInput = {
  assertHome?: (home: string | null) => void | Promise<void>
  reusePreparedLaunch?: boolean
  launchEnv: NodeJS.ProcessEnv
  pollWindowsSandboxMarker?: boolean
}

type MurcottdAccountServices = {
  prepareCodexHome: ReturnType<typeof createCodexRuntimeHomeLaunchPreparation>
  prepareClaudeAuth: PrepareClaudeAuth
  /** Pin auto-resume to the account home that recorded the session. */
  prepareCodexSessionResume: PrepareCodexSessionResume
  runtimeDeps: {
    prepareCodexStructuredLaunch: (input: StructuredLaunchInput) => Promise<string | null>
    resolveCodexStructuredLaunchHome: (
      input: StructuredLaunchInput
    ) => string | null | Promise<string | null>
    prepareCodexCatalogProbeHome: (homePath: string) => void | Promise<void>
    prepareAiVaultSessionResume: (
      args: AiVaultPrepareSessionResumeArgs
    ) => Promise<AiVaultPrepareSessionResumeResult>
  }
  listCodexSessionHomes: () => string[]
  attachToRuntime: (
    runtime: Pick<
      MurcottRuntimeService,
      | 'setAccountServices'
      | 'setCommitMessageAgentEnvironmentResolvers'
      | 'getAutomaticSwitchRuntime'
    >
  ) => void
}

/** WSL accounts remain desktop-owned, including pushed CODEX_HOME and structured launch selection. */
export function createMurcottdAccountServices(args: {
  store: Store
  setClaudeStatusLineListener: (
    listener: ((event: ClaudeStatusLineRateLimits) => void) | null
  ) => void
  registerCleanup: (cleanup: BackendServiceCleanup) => void
  /** Client-provided account homes override host selection, as for PTYs. */
  clientCodexHomes: {
    selectLaunchHome: GetSelectedCodexHomePath
    readLaunchHome: (launchEnv?: NodeJS.ProcessEnv) => string | null | Promise<string | null>
  }
  isWslHost?: () => boolean
}): MurcottdAccountServices | null {
  if ((args.isWslHost ?? isWslHostMurcottdProcess)()) {
    return null
  }
  const { store, clientCodexHomes } = args
  const services = createProviderAccountServices(store, {
    setClaudeStatusLineListener: args.setClaudeStatusLineListener
  })
  args.registerCleanup(() => {
    services.rateLimits.stop()
    args.setClaudeStatusLineListener(null)
  })
  const { codexRuntimeHome } = services
  const prepareCodexHome = createCodexRuntimeHomeLaunchPreparation({
    getRuntimeHome: () => codexRuntimeHome,
    getSettings: () => store.getSettings()
  })
  const prepareClaudeAuth: PrepareClaudeAuth = (target) =>
    services.claudeRuntimeAuth.prepareForClaudeLaunch(target)
  let attachedRuntime: Pick<MurcottRuntimeService, 'getAutomaticSwitchRuntime'> | null = null
  const resumeLaunch = createCodexSessionResumeLaunchPreparation({
    getRuntimeHome: () => codexRuntimeHome,
    getSettings: () => store.getSettings(),
    getRateLimits: () => services.rateLimits,
    advanceBlockedSelection: async (input) =>
      (await attachedRuntime
        ?.getAutomaticSwitchRuntime()
        .adapters.get('codex')
        ?.advanceBlockedSelectionForResume?.(input)) ?? false
  })
  return {
    prepareCodexHome,
    prepareClaudeAuth,
    // Client-owned sessions live outside the host’s trusted home list.
    prepareCodexSessionResume: async (resumeArgs) =>
      (await clientCodexHomes.readLaunchHome(resumeArgs.launchEnv))
        ? null
        : resumeLaunch.prepareCodexSessionResumeForLaunch(resumeArgs),
    runtimeDeps: {
      prepareCodexStructuredLaunch: async ({
        launchEnv,
        pollWindowsSandboxMarker,
        assertHome,
        reusePreparedLaunch
      }) =>
        (await clientCodexHomes.selectLaunchHome(undefined, launchEnv, {
          assertHome,
          reusePreparedLaunch
        })) ??
        prepareCodexHome(undefined, launchEnv, {
          pollWindowsSandboxMarker,
          assertHome,
          reusePreparedLaunch
        }),
      resolveCodexStructuredLaunchHome: ({ launchEnv }) => {
        const clientHome = clientCodexHomes.readLaunchHome(launchEnv)
        if (clientHome instanceof Promise) {
          return clientHome.then(
            (resolved) =>
              resolved ??
              codexRuntimeHome.resolveHostCodexHomePathForLaunchReadOnlyNonBlocking(launchEnv)
          )
        }
        return (
          clientHome ??
          codexRuntimeHome.resolveHostCodexHomePathForLaunchReadOnlyNonBlocking(launchEnv)
        )
      },
      prepareCodexCatalogProbeHome: (homePath) =>
        codexRuntimeHome.prepareHostCodexHomeForReadOnlyAppServer(
          homePath,
          resolveTuiAgentLaunchEnv('codex', store.getSettings())
        ),
      prepareAiVaultSessionResume: (resumeArgs) =>
        prepareCodexAiVaultSessionResume(resumeArgs, {
          runtimeHome: codexRuntimeHome,
          systemCodexHomePath: resolveHostCodexSessionSourceHome(store.getSettings()),
          preparePinnedLaunchHome: (home) => resumeLaunch.prepareCodexPinnedLaunchHome(home)
        })
    },
    listCodexSessionHomes: () => codexRuntimeHome.getHostCodexHomePathsForSessionDiscovery(),
    attachToRuntime: (runtime) => {
      attachedRuntime = runtime
      runtime.setAccountServices({
        claudeAccounts: services.claudeAccounts,
        codexAccounts: services.codexAccounts,
        rateLimits: services.rateLimits
      })
      runtime.setCommitMessageAgentEnvironmentResolvers({
        prepareForCodexLaunch: prepareCodexHome,
        prepareForClaudeLaunch: prepareClaudeAuth,
        resolveBaseEnvironment: () => resolveHostAgentBaseEnvironment(store.getSettings())
      })
    }
  }
}
