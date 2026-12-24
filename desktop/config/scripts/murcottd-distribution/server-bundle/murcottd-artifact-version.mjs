import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  MURCOTTD_MOBILE_WEB_MANIFEST,
  MURCOTTD_VERSION,
  murcottdArtifactFilenames
} from '../../../../src/shared/remote-runtime/murcottd-distribution/murcottd-artifacts.ts'
import { murcottdStandaloneArtifactFilenames } from '../../../../src/shared/remote-runtime/murcottd-distribution/murcottd-standalone-artifacts.ts'
import { readMurcottdMobileWebAssetFilenames } from './murcottd-mobile-web-bundle.mjs'

/** The runtime enters through `.runtime-node`'s executableSha256 string, never its bytes (design D2). */
export function computeMurcottdFullVersion(
  artifactDir,
  { target, agentBrowserFilename, standalone = false }
) {
  const hash = createHash('sha256')
  const filenames = standalone
    ? murcottdStandaloneArtifactFilenames(
        target,
        existsSync(join(artifactDir, MURCOTTD_MOBILE_WEB_MANIFEST))
          ? readMurcottdMobileWebAssetFilenames(artifactDir)
          : null
      )
    : murcottdArtifactFilenames(target, readMurcottdMobileWebAssetFilenames(artifactDir))
  for (const filename of filenames) {
    const artifactPath = join(artifactDir, filename)
    if (!existsSync(artifactPath)) {
      const manifestFile = standalone
        ? 'src/shared/remote-runtime/murcottd-distribution/murcottd-standalone-artifacts.ts'
        : 'src/shared/remote-runtime/murcottd-distribution/murcottd-artifacts.ts'
      throw new Error(
        `murcottd declares ${filename} in ${standalone ? 'STANDALONE_COMMON_FILES' : 'MURCOTTD_ARTIFACTS'} ` +
          `but never emitted it. Add the build step, or drop it from ${manifestFile}.`
      )
    }
    hash.update(readFileSync(artifactPath))
  }
  if (agentBrowserFilename && existsSync(join(artifactDir, agentBrowserFilename))) {
    hash.update(readFileSync(join(artifactDir, agentBrowserFilename)))
  }
  return `${MURCOTTD_VERSION}+${hash.digest('hex').slice(0, 12)}`
}
