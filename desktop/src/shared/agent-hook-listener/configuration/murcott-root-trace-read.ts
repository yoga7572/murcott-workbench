import { existsSync, statSync } from 'node:fs'
import { join, posix, win32 } from 'node:path'
import { isDefinitiveAbsence } from '../../errors/definitive-filesystem-absence'
import { openDirectorySync } from '../../open-directory'

export type MurcottRootTrace = 'absent' | 'present' | 'unknown'

// Check saved markers first (1 stat); Windows treats any existing Murcott folder as a trace.
export function readMurcottRootTrace(
  roots: readonly string[],
  savedProfileMarkers: readonly string[] = [],
  listFolders = process.platform !== 'win32'
): MurcottRootTrace {
  if (savedProfileMarkers.some((marker) => existsSync(marker))) {
    return 'present'
  }
  let result: MurcottRootTrace = 'absent'
  for (const root of new Set(roots)) {
    try {
      if (!listFolders) {
        statSync(root)
        return 'present'
      }
      const directory = openDirectorySync(root)
      try {
        if (directory.readSync() !== null) {
          return 'present'
        }
      } finally {
        directory.closeSync()
      }
    } catch (error) {
      if (!isDefinitiveAbsence(error)) {
        result = 'unknown'
      }
    }
  }
  return result
}

export const savedMurcottProfileMarkers = (userDataPath: string): string[] =>
  ['murcott-profile-index.json', 'murcott-profile-index.json.bak', 'murcott-data.json'].map(
    (name) => join(userDataPath, name)
  )

export const MURCOTT_FOLDER_NAMES = [
  'murcott',
  'Murcott',
  'murcott-shell-dev',
  'murcott-shell-dev-wt'
]
export const MURCOTT_FOLDER_PARENTS = ['.config', '.local/share', 'Library/Application Support']

export function knownMurcottAccountRoots(
  home: string,
  env: NodeJS.ProcessEnv,
  extraParents: readonly string[] = [],
  platform: NodeJS.Platform = process.platform
): string[] {
  const windowsRoamingParents =
    platform === 'win32'
      ? [home, env.USERPROFILE?.trim()]
          .filter((dir): dir is string => Boolean(dir))
          .map((dir) => join(dir, 'AppData', 'Roaming'))
      : []
  const parents = [
    ...MURCOTT_FOLDER_PARENTS.map((parent) => join(home, parent)),
    ...windowsRoamingParents,
    ...[env.XDG_CONFIG_HOME, env.XDG_DATA_HOME, env.APPDATA, ...extraParents]
      .map((dir) => dir?.trim())
      .filter((dir): dir is string => Boolean(dir))
  ]
  const isAbsolutePath = platform === 'win32' ? win32.isAbsolute : posix.isAbsolute
  const inheritedRoots = [env.MURCOTT_USER_DATA_PATH, env.MURCOTT_USER_DATA].filter(
    (dir): dir is string => typeof dir === 'string' && isAbsolutePath(dir)
  )
  return [
    ...new Set([
      ...inheritedRoots,
      join(home, '.murcott-shell'),
      join(home, '.murcott-remote'),
      ...parents.flatMap((parent) => MURCOTT_FOLDER_NAMES.map((name) => join(parent, name)))
    ])
  ]
}
