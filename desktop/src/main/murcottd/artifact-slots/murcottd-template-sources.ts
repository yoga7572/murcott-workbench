import { dirname, join } from 'node:path'
import {
  MURCOTTD_TEMPLATE_TARGETS_DIR,
  isMurcottdExecutableArtifact,
  murcottdArtifactFilenames,
  murcottdTemplateCommonFilenames,
  murcottdTemplatePackagedRipgrep,
  murcottdTemplateTargetFilenames
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import {
  murcottdStandaloneArtifactFilenames,
  murcottdStandaloneTemplateCommonFilenames,
  murcottdStandaloneTemplateTargetFilenames
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-artifacts'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import type { ArtifactSource, ExpectedSha256 } from './murcottd-artifact-source-verification'
import {
  isStandaloneBunTemplateManifest,
  resolveManifestTarget,
  type MurcottdTemplateManifest
} from './murcottd-template-manifest'
import { MurcottdHostUnsupportedError } from '../diagnostics/murcottd-host-unavailable'

export function resolveTemplateArtifactSources(
  templateDir: string,
  target: NodeRuntimeTarget,
  manifest: MurcottdTemplateManifest,
  mobileWebAssets: readonly string[]
): ArtifactSource[] {
  const resolvedTarget = resolveManifestTarget(manifest, target)
  const targetDir = join(templateDir, MURCOTTD_TEMPLATE_TARGETS_DIR, resolvedTarget)
  const targetManifest = manifest.targets[resolvedTarget]
  if (!targetManifest) {
    if (isStandaloneBunTemplateManifest(manifest) && target === 'linux-x64-glibc217') {
      throw new MurcottdHostUnsupportedError(
        'This host has Linux glibc below 2.28, which the standalone Murcott server does not support (minimum glibc 2.28 required).'
      )
    }
    throw new MurcottdHostUnsupportedError(`Packaged murcottd template does not support ${target}`)
  }
  const packagedRipgrep = murcottdTemplatePackagedRipgrep(
    manifest.schemaVersion,
    resolvedTarget,
    targetManifest.packagedRipgrep
  )
  const standalone = isStandaloneBunTemplateManifest(manifest)
  const shared = manifest.packagedCommonPaths
  const targetFiles = new Set(
    standalone
      ? murcottdStandaloneTemplateTargetFilenames(resolvedTarget)
      : murcottdTemplateTargetFilenames(resolvedTarget)
  )
  const allFilenames = standalone
    ? murcottdStandaloneArtifactFilenames(resolvedTarget, mobileWebAssets)
    : murcottdArtifactFilenames(resolvedTarget, mobileWebAssets)
  const required = allFilenames.map((filename) => {
    const rel = shared && Object.hasOwn(shared, filename) ? shared[filename] : undefined
    const root =
      rel || filename === packagedRipgrep
        ? dirname(templateDir)
        : targetFiles.has(filename)
          ? targetDir
          : templateDir
    return {
      filename,
      path: join(root, ...(rel ?? filename).split('/')),
      executable: isMurcottdExecutableArtifact(filename)
    }
  })
  if (!targetManifest.browserName) {
    return required
  }
  return [
    ...required,
    {
      filename: targetManifest.browserName,
      path: join(
        targetManifest.packagedBrowser ? dirname(templateDir) : targetDir,
        targetManifest.browserName
      ),
      executable: true
    }
  ]
}

export function resolveExpectedTemplateSha256(
  target: NodeRuntimeTarget,
  manifest: MurcottdTemplateManifest,
  mobileWebAssets: readonly string[]
): Map<string, ExpectedSha256> {
  const resolvedTarget = resolveManifestTarget(manifest, target)
  const targetManifest = manifest.targets[resolvedTarget]
  if (!targetManifest) {
    if (isStandaloneBunTemplateManifest(manifest) && target === 'linux-x64-glibc217') {
      throw new MurcottdHostUnsupportedError(
        'This host has Linux glibc below 2.28, which the standalone Murcott server does not support (minimum glibc 2.28 required).'
      )
    }
    throw new MurcottdHostUnsupportedError(`Packaged murcottd template does not support ${target}`)
  }
  const standalone = isStandaloneBunTemplateManifest(manifest)
  const expected = new Map<string, ExpectedSha256>()
  const commonFiles = standalone
    ? murcottdStandaloneTemplateCommonFilenames(mobileWebAssets)
    : murcottdTemplateCommonFilenames(mobileWebAssets)
  for (const filename of commonFiles) {
    const sha256 = manifest.commonSha256[filename]
    if (!sha256) {
      throw new Error(`Packaged murcottd template manifest omits ${filename}`)
    }
    expected.set(filename, { sha256, label: `murcottd template ${filename}` })
  }
  const targetFiles = standalone
    ? murcottdStandaloneTemplateTargetFilenames(resolvedTarget)
    : murcottdTemplateTargetFilenames(resolvedTarget)
  for (const filename of targetFiles) {
    const sha256 = targetManifest.files[filename]
    if (!sha256) {
      throw new Error(`Packaged murcottd template manifest omits ${target} ${filename}`)
    }
    expected.set(filename, { sha256, label: `${target} ${filename}` })
  }
  if (targetManifest.browserName && targetManifest.browserSha256) {
    if (expected.has(targetManifest.browserName)) {
      throw new Error(`Packaged murcottd template ${target} browser name collides with a slot file`)
    }
    expected.set(targetManifest.browserName, {
      sha256: targetManifest.browserSha256,
      label: `${target} browser`
    })
  }
  return expected
}
