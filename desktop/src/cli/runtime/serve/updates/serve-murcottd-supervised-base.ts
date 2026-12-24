import { readFile, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { isValidAppVersion } from '../../../../shared/app-lifecycle/identity/app-version'
import { MURCOTTD_TEMPLATE_MANIFEST_FILENAME } from '../../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import {
  MURCOTTD_ACTIVATION_FILENAME,
  MURCOTTD_ACTIVATION_TRANSACTION_DIRNAME
} from '../../../../main/managed-server/murcottd-serve-update-runtime'
import { SERVE_RUNTIME_ENV } from '../../../../shared/remote-runtime/serve-supervisor/murcottd-local-serve-selection'
import {
  MURCOTTD_REMOTE_DIRNAME,
  parseMurcottdServerTarballManifest,
  type MurcottdServerTarballManifest
} from '../../../../shared/remote-runtime/serve-supervisor/murcottd-supervised-update-handoff'
import { resolveForegroundMurcottExecutable } from '../../murcott-app-executable'
import { resolveLocalServeRuntime } from '../startup/serve-murcottd-launch'
import { errorMessage } from '../../../../shared/errors/error-message'
import { PACKAGED_APP_ROOT_NAME } from '../supervision/serve-supervisor-relocation'
import type { SupervisedMurcottdBootBlocked } from './serve-murcottd-slot-selection'

/** The build a supervised server falls back to: a server tarball, or the Linux desktop package that started it. */
export type SupervisedMurcottdBase = {
  kind: 'tarball' | 'package'
  appVersion: string
  runtime: MurcottdServerTarballManifest['runtime']
  /** The base's own murcottd; a package unpacks it first, so this runs only when the base must be named or proven. */
  build: () => Promise<{ murcottdVersion: string; dir: string }>
}

export async function readSupervisedMurcottdBase(
  appRoot: string,
  userDataPath: string
): Promise<SupervisedMurcottdBase | null> {
  try {
    await stat(join(appRoot, 'bin', 'murcott-shell-ide'))
    const manifest = parseMurcottdServerTarballManifest(
      await readFile(join(appRoot, 'VERSION'), 'utf8')
    )
    if (manifest) {
      const build = { murcottdVersion: manifest.murcottdVersion, dir: join(appRoot, 'murcottd') }
      const { appVersion, runtime } = manifest
      return { kind: 'tarball', appVersion, runtime, build: async () => build }
    }
  } catch {
    // Not a server tarball; it may be the desktop package.
  }
  return basename(appRoot) === PACKAGED_APP_ROOT_NAME
    ? readPackageBase(appRoot, userDataPath)
    : null
}

/** Boot selection's read: a package it cannot read blocks and retries, never boots over the record. */
export function readBootBase(
  appRoot: string,
  userDataPath: string
): Promise<SupervisedMurcottdBase | SupervisedMurcottdBootBlocked | null> {
  return readSupervisedMurcottdBase(appRoot, userDataPath).catch((error: unknown) => ({
    kind: 'blocked',
    code: 'murcottd_boot_base_unreadable',
    slot: null,
    retry: true,
    diagnostic: `The installed Murcott package could not be read, so nothing was started: ${errorMessage(error)}`
  }))
}

/** Throws while the package cannot be read (an install in progress), so a committed slot is never skipped for it. */
async function readPackageBase(
  appRoot: string,
  userDataPath: string
): Promise<SupervisedMurcottdBase | null> {
  const pkg: unknown = JSON.parse(await readFile(join(appRoot, 'out', 'package.json'), 'utf8'))
  const appVersion = pkg && typeof pkg === 'object' && 'version' in pkg ? pkg.version : null
  if (typeof appVersion !== 'string' || !isValidAppVersion(appVersion)) {
    throw new Error(`the installed Murcott package names no valid version (${String(appVersion)}).`)
  }
  const manifest = await readFile(
    join(dirname(appRoot), 'murcottd-template', MURCOTTD_TEMPLATE_MANIFEST_FILENAME),
    'utf8'
  ).catch(async (error: unknown) => {
    // Local builds may ship no server, so Electron serves them, unless this profile already took an update.
    if (isMissing(error) && !(await hasActivationState(userDataPath))) {
      return null
    }
    throw error
  })
  if (manifest === null) {
    return null
  }
  const template: unknown = JSON.parse(manifest)
  const named = template && typeof template === 'object' && 'runtime' in template
  return {
    kind: 'package',
    appVersion,
    runtime: named && template.runtime === 'standalone-bun' ? 'standalone-bun' : 'node',
    build: async () => {
      // The package's own server, whatever this profile would choose, so recovery never depends on live state.
      const selection = await resolveLocalServeRuntime({
        executable: resolveForegroundMurcottExecutable(),
        appRoot,
        userDataPath,
        usesMacUpdateHandoff: false,
        env: { ...process.env, [SERVE_RUNTIME_ENV]: 'murcottd' }
      })
      if (selection.kind !== 'murcottd') {
        throw new Error(`the package's server could not be prepared: ${selection.reason}`)
      }
      return {
        murcottdVersion: selection.version,
        dir: dirname(selection.entry || selection.runtime)
      }
    }
  }
}

const isMissing = (error: unknown): boolean =>
  typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'

/** Unsure is never absent: only a confirmed-missing marker lets the package fall back to Electron. */
async function hasActivationState(userDataPath: string): Promise<boolean> {
  const remote = join(userDataPath, MURCOTTD_REMOTE_DIRNAME)
  const markers = [MURCOTTD_ACTIVATION_FILENAME, MURCOTTD_ACTIVATION_TRANSACTION_DIRNAME]
  const found = await Promise.all(
    markers.map((name) =>
      stat(join(remote, name)).then(
        () => true,
        (error: unknown) => {
          if (isMissing(error)) {
            return false
          }
          throw error
        }
      )
    )
  )
  return found.some(Boolean)
}
