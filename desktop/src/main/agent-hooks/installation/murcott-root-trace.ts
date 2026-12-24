import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  knownMurcottAccountRoots,
  readMurcottRootTrace,
  savedMurcottProfileMarkers,
  type MurcottRootTrace
} from '../../../shared/agent-hook-listener/configuration/murcott-root-trace-read'

let traceAtEntry: MurcottRootTrace = 'unknown'

export {
  knownMurcottAccountRoots,
  readMurcottRootTrace,
  savedMurcottProfileMarkers,
  type MurcottRootTrace
}

export function captureMurcottRootTraceAtEntry(
  roots: readonly string[],
  savedProfileMarkers: readonly string[]
): void {
  traceAtEntry = readMurcottRootTrace(roots, savedProfileMarkers)
}

export function desktopMurcottEntryTraceInput(
  desktopApp: { getPath(name: 'appData'): string; getName(): string },
  userDataPath: string,
  home: string = homedir(),
  env: NodeJS.ProcessEnv = process.env
): [roots: string[], savedProfileMarkers: string[]] {
  const appDataPath = desktopApp.getPath('appData')
  const trimmedName = desktopApp.getName().trim()
  return [
    [
      userDataPath,
      ...(trimmedName ? [join(appDataPath, trimmedName)] : []),
      ...knownMurcottAccountRoots(home, env, [appDataPath])
    ],
    savedMurcottProfileMarkers(userDataPath)
  ]
}

export const murcottRootTraceAtEntry = (): MurcottRootTrace => traceAtEntry
