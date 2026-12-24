import { createHash } from 'node:crypto'
import { createReadStream, existsSync } from 'node:fs'
import { access, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import {
  MURCOTTD_MOBILE_WEB_MANIFEST,
  MURCOTTD_SERVER_TARGET_FILENAME,
  MURCOTTD_VERSION,
  murcottdArtifactFilenames,
  murcottdMobileWebAssetFilenames
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { murcottdStandaloneArtifactFilenames } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-artifacts'
import {
  COMPAT_SERVER_TARGETS,
  SERVER_TARGETS
} from '../../../shared/node-runtime/node-runtime-pin'
import { murcottdAgentBrowserNativeName } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-agent-browser-name'

/** Hash installed bytes in the build's order; a version marker is not proof of delivery. */
export async function readMurcottdArtifactIdentity(directory: string): Promise<string> {
  const hash = createHash('sha256')
  for (const filename of await listMurcottdArtifactFilenames(directory)) {
    for await (const chunk of createReadStream(join(directory, filename))) {
      hash.update(chunk)
    }
  }
  return `${MURCOTTD_VERSION}+${hash.digest('hex').slice(0, 12)}`
}

/** The installed files the artifact identity covers, in the build's order. */
export async function listMurcottdArtifactFilenames(directory: string): Promise<string[]> {
  const pathExists = (filename: string): Promise<boolean> =>
    access(join(directory, filename)).then(
      () => true,
      () => false
    )
  const standaloneBin = (await pathExists('murcottd.exe'))
    ? 'murcottd.exe'
    : (await pathExists('murcottd'))
      ? 'murcottd'
      : null
  if (standaloneBin) {
    if (await pathExists(MURCOTTD_SERVER_TARGET_FILENAME)) {
      const target = z
        .enum([...SERVER_TARGETS, ...COMPAT_SERVER_TARGETS])
        .parse((await readFile(join(directory, MURCOTTD_SERVER_TARGET_FILENAME), 'utf8')).trim())
      const platform = target.startsWith('win32-')
        ? 'win32'
        : target.startsWith('darwin-')
          ? 'darwin'
          : 'linux'
      const browser = murcottdAgentBrowserNativeName(
        platform,
        target.split('-')[1] ?? '',
        target.endsWith('-musl') ? 'musl' : 'glibc'
      )
      const mobileWebAssets = (await pathExists(MURCOTTD_MOBILE_WEB_MANIFEST))
        ? murcottdMobileWebAssetFilenames(
            await readFile(join(directory, MURCOTTD_MOBILE_WEB_MANIFEST), 'utf8')
          )
        : null
      const filenames = murcottdStandaloneArtifactFilenames(target, mobileWebAssets)
      if (await pathExists(browser)) {
        filenames.push(browser)
      }
      return filenames
    }
    const exeSuffix = standaloneBin.endsWith('.exe') ? '.exe' : ''
    const candidates = [
      standaloneBin,
      `bin/murcott-terminal-host${exeSuffix}`,
      `bin/murcott-sidecar${exeSuffix}`
    ]
    const present = await Promise.all(candidates.map(pathExists))
    return candidates.filter((_, index) => present[index])
  }
  const target = z
    .enum([...SERVER_TARGETS, ...COMPAT_SERVER_TARGETS])
    .parse((await readFile(join(directory, MURCOTTD_SERVER_TARGET_FILENAME), 'utf8')).trim())
  const platform = target.startsWith('win32-')
    ? 'win32'
    : target.startsWith('darwin-')
      ? 'darwin'
      : 'linux'
  const browser = murcottdAgentBrowserNativeName(
    platform,
    target.split('-')[1] ?? '',
    target.endsWith('-musl') ? 'musl' : 'glibc'
  )
  const filenames = murcottdArtifactFilenames(
    target,
    murcottdMobileWebAssetFilenames(
      await readFile(join(directory, MURCOTTD_MOBILE_WEB_MANIFEST), 'utf8')
    )
  )
  if (existsSync(join(directory, browser))) {
    filenames.push(browser)
  }
  return filenames
}
