// Remember repeatable deployment refusals per app version; host-fixable settings must be reprobed.

export class MurcottdHostUnsupportedError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MurcottdHostUnsupportedError'
  }
}

export class MurcottdArtifactsUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MurcottdArtifactsUnavailableError'
  }
}

export class MurcottdStdioBridgeUnavailableError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'MurcottdStdioBridgeUnavailableError'
  }
}

export const MURCOTTD_TUNNEL_UNAVAILABLE_REASON = 'ssh_tunnel_unavailable'
export const MURCOTTD_WINDOWS_LAUNCH_REFUSED_CODE = 'murcottd_windows_launch_refused'
export const MURCOTTD_WINDOWS_COMMAND_LINE_UNSAFE_CODE = 'murcottd_windows_command_line_unsafe'

export type MurcottdHostUnavailableReason =
  | 'unsupported_host'
  | 'artifacts_unavailable'
  | 'libc_unidentified'
  | 'runtime_self_test'
  | 'runtime_noexec'
  | 'windows_build_unsupported'
  | 'windows_no_extractor'
  | 'security_software'
  | 'native_preflight'
  | typeof MURCOTTD_TUNNEL_UNAVAILABLE_REASON

const UNAVAILABLE_BY_ERROR_NAME: Record<string, MurcottdHostUnavailableReason> = {
  MurcottdHostUnsupportedError: 'unsupported_host',
  MurcottdArtifactsUnavailableError: 'artifacts_unavailable',
  MurcottdRemoteLaunchUnsupportedError: 'unsupported_host',
  UnidentifiedHostLibcError: 'libc_unidentified',
  RemoteNodeRuntimeSelfTestError: 'runtime_self_test',
  RemoteNodeRuntimeNoexecError: 'runtime_noexec',
  RemoteWindowsBuildUnsupportedError: 'windows_build_unsupported',
  RemoteNodeRuntimeNoExtractorError: 'windows_no_extractor',
  RemoteNodeRuntimeSecurityModifiedError: 'security_software',
  MurcottdStdioBridgeUnavailableError: MURCOTTD_TUNNEL_UNAVAILABLE_REASON,
  MurcottdWindowsLaunchRefusedError: 'unsupported_host',
  MurcottdWindowsCommandLineError: 'unsupported_host'
}

// Native preflight, PTY self-test and permanent Windows refusals repeat; transient races do not.
const UNAVAILABLE_BY_DEFERRAL_CODE: Record<string, MurcottdHostUnavailableReason> = {
  murcottd_candidate_preflight_failed: 'native_preflight',
  murcottd_activation_pty_self_test_failed: 'native_preflight',
  [MURCOTTD_WINDOWS_LAUNCH_REFUSED_CODE]: 'unsupported_host',
  [MURCOTTD_WINDOWS_COMMAND_LINE_UNSAFE_CODE]: 'unsupported_host'
}

// Reprobed on every connect, so fixing or upgrading the host needs no new Murcott version.
const FIXABLE_ON_HOST: ReadonlySet<string> = new Set<MurcottdHostUnavailableReason>([
  'runtime_noexec',
  'windows_build_unsupported',
  'windows_no_extractor'
])

export function isMurcottdHostUnavailableFixableOnHost(reason: string): boolean {
  return FIXABLE_ON_HOST.has(reason)
}

export function murcottdCandidateLaunchFailureCode(error: unknown): string {
  const code = error instanceof Error && 'code' in error ? error.code : undefined
  return code === MURCOTTD_WINDOWS_LAUNCH_REFUSED_CODE ||
    code === MURCOTTD_WINDOWS_COMMAND_LINE_UNSAFE_CODE
    ? code
    : 'murcottd_candidate_launch_failed'
}

export function classifyMurcottdHostUnavailable(
  failure: unknown
): MurcottdHostUnavailableReason | null {
  if (failure instanceof Error) {
    return UNAVAILABLE_BY_ERROR_NAME[failure.name] ?? null
  }
  if (failure && typeof failure === 'object' && 'code' in failure) {
    const code = failure.code
    return typeof code === 'string' ? (UNAVAILABLE_BY_DEFERRAL_CODE[code] ?? null) : null
  }
  return null
}
