import { basename } from 'node:path'

export const MURCOTT_INTERNAL_CHILD_FLAG = '--murcott-internal-child'

export const MURCOTT_INTERNAL_CHILD_NAMES = [
  'cli',
  'daemon-entry',
  'daemon-relay-entry',
  'session-scanner-service-entry',
  'computer-sidecar',
  'backend-entry',
  'utility-worker-host-entry',
  'plugin-host-entry',
  'wsl-transcript-fs-process-entry',
  'run-script',
  'stdio-bridge',
  'read-readiness-pid',
  'owner-admission',
  'cross-ns-socket-probe'
] as const

export type MurcottInternalChildName = (typeof MURCOTT_INTERNAL_CHILD_NAMES)[number]

const INTERNAL_CHILD_NAME_SET: ReadonlySet<string> = new Set(MURCOTT_INTERNAL_CHILD_NAMES)

const ENTRY_FILENAME_TO_CHILD_NAME: Readonly<Record<string, MurcottInternalChildName>> = {
  'cli-entry.js': 'cli',
  'cli-entry.cjs': 'cli',
  'cli-entry.ts': 'cli',
  'daemon-entry.js': 'daemon-entry',
  'daemon-entry.cjs': 'daemon-entry',
  'daemon-entry.ts': 'daemon-entry',
  'daemon-relay-entry.js': 'daemon-relay-entry',
  'daemon-relay-entry.cjs': 'daemon-relay-entry',
  'daemon-relay-entry.ts': 'daemon-relay-entry',
  'session-scanner-service-entry.js': 'session-scanner-service-entry',
  'session-scanner-service-entry.cjs': 'session-scanner-service-entry',
  'session-scanner-service-entry.ts': 'session-scanner-service-entry',
  'computer-sidecar.js': 'computer-sidecar',
  'computer-sidecar.cjs': 'computer-sidecar',
  'computer-sidecar.ts': 'computer-sidecar',
  'utility-worker-host-entry.js': 'utility-worker-host-entry',
  'utility-worker-host-entry.cjs': 'utility-worker-host-entry',
  'utility-worker-host-entry.ts': 'utility-worker-host-entry',
  'plugin-host-entry.js': 'plugin-host-entry',
  'plugin-host-entry.cjs': 'plugin-host-entry',
  'plugin-host-entry.ts': 'plugin-host-entry',
  'wsl-transcript-fs-process-entry.js': 'wsl-transcript-fs-process-entry',
  'wsl-transcript-fs-process-entry.cjs': 'wsl-transcript-fs-process-entry',
  'wsl-transcript-fs-process-entry.ts': 'wsl-transcript-fs-process-entry'
}

export function isMurcottInternalChildName(value: string): value is MurcottInternalChildName {
  return INTERNAL_CHILD_NAME_SET.has(value)
}

export function resolveMurcottInternalChildName(
  entryPathOrName: string
): MurcottInternalChildName | null {
  if (isMurcottInternalChildName(entryPathOrName)) {
    return entryPathOrName
  }
  return ENTRY_FILENAME_TO_CHILD_NAME[basename(entryPathOrName)] ?? null
}

export function buildMurcottInternalChildArgs(
  childName: MurcottInternalChildName,
  args: readonly string[] = []
): string[] {
  return [MURCOTT_INTERNAL_CHILD_FLAG, childName, ...args]
}
