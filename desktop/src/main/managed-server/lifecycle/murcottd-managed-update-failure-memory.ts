// Remember failures only for this session so restarting retries once.
export type MurcottdUpdateFailureHost = { kind: 'ssh' | 'wsl'; id: string }

export type MurcottdUpdateFailure = { code: string; reason: string }

const failedThisLaunch = new Map<string, MurcottdUpdateFailure>()

function key(host: MurcottdUpdateFailureHost): string {
  return `${host.kind}:${host.id}`
}

export function recordMurcottdUpdateFailedThisLaunch(
  host: MurcottdUpdateFailureHost,
  failure: MurcottdUpdateFailure
): void {
  failedThisLaunch.set(key(host), failure)
}

export function murcottdUpdateFailureThisLaunch(
  host: MurcottdUpdateFailureHost
): MurcottdUpdateFailure | null {
  return failedThisLaunch.get(key(host)) ?? null
}

export function murcottdUpdateFailedThisLaunch(host: MurcottdUpdateFailureHost): boolean {
  return failedThisLaunch.has(key(host))
}

export function clearMurcottdUpdateFailedThisLaunch(host: MurcottdUpdateFailureHost): void {
  failedThisLaunch.delete(key(host))
}
