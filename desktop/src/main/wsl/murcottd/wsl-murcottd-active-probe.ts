/**
 * WSL reads an active slot's liveness, readiness and pid in one guest command; SSH keeps
 * `probeActiveMurcottdReadiness`'s separate reads. The answers are judged exactly as those are.
 */
import type { MurcottdHostTarget } from '../../managed-server/install/murcottd-host-transport'
import type { MurcottdRemoteContext } from '../../managed-server/install/murcottd-remote-context'
import { murcottdLivenessProbeCommand } from '../../managed-server/install/murcottd-remote-launch'
import { readMurcottdReadinessNowCommand } from '../../managed-server/install/murcottd-remote-readiness-wait'
import { execMurcottdRemote } from '../../managed-server/install/murcottd-remote-runtime-control'
import { MURCOTTD_PID_FILENAME } from '../../managed-server/install/murcottd-remote-host-support'
import { managedMurcottdInstallDir } from '../../managed-server/lifecycle/murcottd-managed-runtime-context'
import {
  activeMurcottdReadinessFromOutput,
  assertActiveMurcottdLive,
  MurcottdActiveReadinessError
} from '../../managed-server/activation/murcottd-active-readiness'
import { computeLocalMurcottdBuildHash } from '../../managed-server/install/murcottd-local-build-hash'
import type { ServeReadiness } from '../../server/serve-readiness'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { MURCOTTD_WSL_HOST_ENV } from '../../../shared/remote-runtime/serve-supervisor/murcottd-server-launch-env'
import { execCommand } from '../../ssh/remote-exec/remote-exec-command'
import { joinRemotePath } from '../../ssh/remote-host/ssh-remote-platform'

const SECTION_END = '__MURCOTT_WSL_ACTIVE_PROBE_END__'
const WSL_HOST_LAUNCH = '__MURCOTT_WSL_HOST_LAUNCH__'
const OTHER_LAUNCH = '__MURCOTT_OTHER_LAUNCH__'

/**
 * How the serving murcottd was started: by a WSL host (it carries the marker), some other way
 * (usually an SSH host pointed at the distro, #43632), or unknown when its environment is unreadable.
 */
export type WslMurcottdLaunchMode = 'wsl-host' | 'other' | 'unknown'

type WslContext = MurcottdRemoteContext<MurcottdHostTarget>

function pidFile(context: WslContext, fullVersion: string): string {
  return quotePosixShell(
    joinRemotePath(
      context.host,
      managedMurcottdInstallDir(context, fullVersion),
      MURCOTTD_PID_FILENAME
    )
  )
}

function pidCommand(context: WslContext, fullVersion: string): string {
  return `cat ${pidFile(context, fullVersion)} 2>/dev/null || true`
}

/**
 * The readiness file says nothing of the launch, so read the process's own environment. An
 * unreadable or empty one (another user's process, a kernel thread) prints nothing: unknown.
 */
function launchModeCommand(context: WslContext, fullVersion: string): string {
  return (
    `murcottd_lp=$(cat ${pidFile(context, fullVersion)} 2>/dev/null); case "$murcottd_lp" in "" | *[!0-9]*) ;; ` +
    `*) murcottd_le=$(tr '\\0' '\\n' 2>/dev/null < "/proc/$murcottd_lp/environ"); ` +
    `if [ -n "$murcottd_le" ]; then if printf '%s\\n' "$murcottd_le" | ` +
    `grep -qx ${quotePosixShell(`${MURCOTTD_WSL_HOST_ENV}=1`)}; then echo ${WSL_HOST_LAUNCH}; ` +
    `else echo ${OTHER_LAUNCH}; fi; fi;; esac`
  )
}

function parseLaunchMode(output: string): WslMurcottdLaunchMode {
  // A pid file without its newline runs the pid and the answer together.
  return output.includes(WSL_HOST_LAUNCH)
    ? 'wsl-host'
    : output.includes(OTHER_LAUNCH)
      ? 'other'
      : 'unknown'
}

function parsePid(output: string): number | null {
  const pid = Number.parseInt(output, 10)
  return Number.isSafeInteger(pid) && pid > 0 ? pid : null
}

export async function readWslMurcottdPid(
  context: WslContext,
  fullVersion: string,
  signal?: AbortSignal
): Promise<number | null> {
  return parsePid(
    await execCommand(context.connection, pidCommand(context, fullVersion), { signal })
  )
}

/** Each section ends with a marker on its own line; the newline before it is the probe's own. */
export function wslMurcottdActiveProbeCommand(context: WslContext, fullVersion: string): string {
  const installDir = managedMurcottdInstallDir(context, fullVersion)
  const end = `printf '\\n%s\\n' ${SECTION_END}`
  return [
    murcottdLivenessProbeCommand(context.host, installDir),
    end,
    readMurcottdReadinessNowCommand(context.host, installDir),
    end,
    pidCommand(context, fullVersion),
    // Same section as the pid: parsePid reads only its first number.
    launchModeCommand(context, fullVersion)
  ].join('\n')
}

export async function probeWslActiveMurcottd(
  context: WslContext,
  localMurcottdDir: string,
  fullVersion: string,
  signal?: AbortSignal
): Promise<{ readiness: ServeReadiness; pid: number | null; launch: WslMurcottdLaunchMode }> {
  const output = await execMurcottdRemote(
    { conn: context.connection, host: context.host, signal },
    wslMurcottdActiveProbeCommand(context, fullVersion)
  )
  const sections = output.split(`\n${SECTION_END}\n`)
  if (sections.length !== 3) {
    throw new MurcottdActiveReadinessError(
      'unverifiable',
      `murcottd ${fullVersion} process state is unverifiable.`
    )
  }
  const [liveness = '', readiness = '', pid = ''] = sections
  const expectation = { buildHash: computeLocalMurcottdBuildHash(localMurcottdDir), fullVersion }
  assertActiveMurcottdLive(liveness, expectation)
  return {
    readiness: activeMurcottdReadinessFromOutput(context.host, readiness, expectation),
    pid: parsePid(pid),
    launch: parseLaunchMode(pid)
  }
}
