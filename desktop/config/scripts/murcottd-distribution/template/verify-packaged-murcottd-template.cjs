const { createHash } = require('node:crypto')
const { existsSync, lstatSync, readFileSync, readdirSync } = require('node:fs')
const { basename, join, relative, sep } = require('node:path')
const {
  MURCOTTD_MOBILE_WEB_MANIFEST,
  MURCOTTD_NODE_RUNTIME_MARKER_FILENAME,
  MURCOTTD_SERVER_TARGET_FILENAME,
  MURCOTTD_TEMPLATE_MANIFEST_FILENAME,
  MURCOTTD_TEMPLATE_TARGETS_DIR,
  isSafeMurcottdPackagedCommonPath,
  murcottdMobileWebAssetFilenames,
  murcottdTemplateCommonFilenames,
  murcottdTemplatePackagedRipgrep,
  murcottdTemplateTargetFilenames
} = require('../../../../src/shared/remote-runtime/murcottd-distribution/murcottd-artifacts.ts')
const { verifyNativeBinaryFormat } = require('../../native-build/native-binary-format.mjs')
const {
  COMPAT_SLOT_GLIBC_FLOOR,
  verifyLinuxGlibcFloor
} = require('../../native-build/linux/verify-linux-glibc-floor.cjs')
const {
  isMurcottdNativeBinaryArtifact,
  murcottdStandaloneTemplateCommonFilenames,
  murcottdStandaloneTemplateTargetFilenames
} = require('../../../../src/shared/remote-runtime/murcottd-distribution/murcottd-standalone-artifacts.ts')
const {
  COMPAT_SERVER_TARGETS,
  MURCOTTD_TEMPLATE_TARGETS,
  pinnedNodeRuntimeAsset
} = require('../../../../src/shared/node-runtime/node-runtime-pin.ts')

const SHA256_PATTERN = /^[a-f0-9]{64}$/
const BROWSER_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const TEMPLATE_SCHEMA_VERSION = 3

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function readManifest(templateDir) {
  const path = join(templateDir, MURCOTTD_TEMPLATE_MANIFEST_FILENAME)
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch (error) {
    throw new Error(
      `[verify-packaged-murcottd-template] invalid manifest at ${path}: ${error instanceof Error ? error.message : String(error)}`
    )
  }
}

function requireRecord(value, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`[verify-packaged-murcottd-template] ${label} must be an object`)
  }
  return value
}

function requireSha256(value, label) {
  if (typeof value !== 'string' || !SHA256_PATTERN.test(value)) {
    throw new Error(`[verify-packaged-murcottd-template] ${label} must be a SHA-256 digest`)
  }
  return value
}

function requireRegularFile(path, label) {
  let metadata
  try {
    metadata = lstatSync(path)
  } catch {
    throw new Error(`[verify-packaged-murcottd-template] missing ${label} at ${path}`)
  }
  if (!metadata.isFile() || metadata.isSymbolicLink()) {
    throw new Error(`[verify-packaged-murcottd-template] ${label} is not a regular file at ${path}`)
  }
}

function verifyFile(path, expected, label) {
  requireRegularFile(path, label)
  const actual = sha256(path)
  if (actual !== expected) {
    throw new Error(
      `[verify-packaged-murcottd-template] ${label} checksum mismatch: expected ${expected}, got ${actual}`
    )
  }
}

function requireExactNames(actual, expected, label) {
  const actualNames = [...actual].sort()
  const expectedNames = [...expected].sort()
  if (
    actualNames.length !== expectedNames.length ||
    actualNames.some((name, index) => name !== expectedNames[index])
  ) {
    throw new Error(
      `[verify-packaged-murcottd-template] ${label} mismatch: expected=${expectedNames.join(',')} actual=${actualNames.join(',')}`
    )
  }
}

function listFiles(root) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter((entry) => !entry.isDirectory())
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join('/'))
}

function requireContent(path, expected, label) {
  if (readFileSync(path, 'utf8').trim() !== expected) {
    throw new Error(`[verify-packaged-murcottd-template] ${label} disagrees`)
  }
}

function readPackagedCommonPaths(manifest) {
  const hasPackagedCommon = Object.hasOwn(manifest, 'packagedCommonPaths')
  if (hasPackagedCommon && manifest.schemaVersion !== 5 && manifest.schemaVersion !== 6) {
    throw new Error(
      '[verify-packaged-murcottd-template] packagedCommonPaths requires schemaVersion 5 or 6'
    )
  }
  return hasPackagedCommon ? requireRecord(manifest.packagedCommonPaths, 'packagedCommonPaths') : {}
}

function resolveMurcottdTemplateCommonResourcePath(filename, packagedCommonPaths) {
  const sharedRel = Object.hasOwn(packagedCommonPaths, filename)
    ? packagedCommonPaths[filename]
    : undefined
  if (sharedRel !== undefined) {
    if (!isSafeMurcottdPackagedCommonPath(sharedRel)) {
      throw new Error(
        `[verify-packaged-murcottd-template] invalid packagedCommonPaths target for ${filename}: ${String(sharedRel)}`
      )
    }
    return { resourceRelPath: sharedRel, isShared: true }
  }
  return { resourceRelPath: `murcottd-template/${filename}`, isShared: false }
}

function parseMurcottdTemplateTargetManifest(target, value, schemaVersion) {
  const targetManifest = requireRecord(value, `${target} manifest`)
  const files = requireRecord(targetManifest.files, `${target} files`)
  const packagedRipgrep = murcottdTemplatePackagedRipgrep(
    schemaVersion,
    target,
    targetManifest.packagedRipgrep
  )
  const hasBrowserName = Object.hasOwn(targetManifest, 'browserName')
  const hasBrowserSha256 = Object.hasOwn(targetManifest, 'browserSha256')
  if (hasBrowserName !== hasBrowserSha256) {
    throw new Error(
      `[verify-packaged-murcottd-template] ${target} browserName and browserSha256 must both be present`
    )
  }
  const packagedBrowser = Object.hasOwn(targetManifest, 'packagedBrowser')
  if (packagedBrowser && (targetManifest.packagedBrowser !== true || !hasBrowserName)) {
    throw new Error(`[verify-packaged-murcottd-template] ${target} packagedBrowser is invalid`)
  }
  let browserName = null
  if (hasBrowserName) {
    browserName = targetManifest.browserName
    if (
      typeof browserName !== 'string' ||
      !BROWSER_NAME_PATTERN.test(browserName) ||
      basename(browserName) !== browserName
    ) {
      throw new Error(`[verify-packaged-murcottd-template] ${target} browserName is invalid`)
    }
  }
  const targetPrefix = `murcottd-template/${MURCOTTD_TEMPLATE_TARGETS_DIR}/${target}`
  return {
    targetManifest,
    files,
    packagedRipgrep,
    hasBrowserName,
    browserName,
    packagedBrowser,
    resolveFileResourcePath: (filename) =>
      filename === packagedRipgrep ? filename : `${targetPrefix}/${filename}`,
    browserResourcePath: hasBrowserName
      ? packagedBrowser
        ? browserName
        : `${targetPrefix}/${browserName}`
      : null
  }
}

/** Returns every `resources/`-relative file path referenced by an `murcottd-template.json` manifest. */
function listMurcottdTemplateResourcePaths(manifest) {
  const record = requireRecord(manifest, 'manifest')
  const packagedCommonPaths = readPackagedCommonPaths(record)
  const commonSha256 = requireRecord(record.commonSha256, 'commonSha256')
  const manifestTargets = requireRecord(record.targets, 'targets')
  const paths = new Set([`murcottd-template/${MURCOTTD_TEMPLATE_MANIFEST_FILENAME}`])
  for (const filename of Object.keys(commonSha256)) {
    paths.add(
      resolveMurcottdTemplateCommonResourcePath(filename, packagedCommonPaths).resourceRelPath
    )
  }
  for (const [target, value] of Object.entries(manifestTargets)) {
    const parsed = parseMurcottdTemplateTargetManifest(target, value, record.schemaVersion)
    for (const filename of Object.keys(parsed.files)) {
      paths.add(parsed.resolveFileResourcePath(filename))
    }
    if (parsed.browserResourcePath) {
      paths.add(parsed.browserResourcePath)
    }
  }
  return [...paths].sort()
}

function verifyTarget(resourcesDir, templateDir, target, value, schemaVersion, standalone) {
  const {
    targetManifest,
    files,
    packagedRipgrep,
    hasBrowserName,
    browserName,
    packagedBrowser,
    resolveFileResourcePath,
    browserResourcePath
  } = parseMurcottdTemplateTargetManifest(target, value, schemaVersion)
  const expectedFiles = standalone
    ? murcottdStandaloneTemplateTargetFilenames(target)
    : murcottdTemplateTargetFilenames(target)
  requireExactNames(Object.keys(files), expectedFiles, `${target} manifest inventory`)
  const targetDir = join(templateDir, MURCOTTD_TEMPLATE_TARGETS_DIR, target)
  const [targetPlatform, targetArch, targetLibc] = target.split('-')
  const formatOptions =
    targetLibc && targetLibc !== 'glibc217'
      ? { libc: targetLibc }
      : targetLibc === 'glibc217'
        ? { libc: 'glibc' }
        : {}
  for (const filename of expectedFiles) {
    const filePath = join(resourcesDir, ...resolveFileResourcePath(filename).split('/'))
    verifyFile(
      filePath,
      requireSha256(files[filename], `${target} ${filename} checksum`),
      `${target} ${filename}`
    )
    if (isMurcottdNativeBinaryArtifact(filename)) {
      verifyNativeBinaryFormat(filePath, targetPlatform, targetArch, formatOptions)
    }
  }
  requireContent(
    join(targetDir, MURCOTTD_SERVER_TARGET_FILENAME),
    target,
    `${target} server target`
  )
  if (standalone) {
    const murcottdExe = targetPlatform === 'win32' ? 'murcottd.exe' : 'murcottd'
    requireContent(
      join(targetDir, '.build-hash'),
      requireSha256(files[murcottdExe], `${target} ${murcottdExe} checksum`).slice(0, 16),
      `${target} .build-hash`
    )
  } else {
    requireContent(
      join(targetDir, MURCOTTD_NODE_RUNTIME_MARKER_FILENAME),
      pinnedNodeRuntimeAsset(target).executableSha256,
      `${target} runtime reference`
    )
  }

  const inventory = expectedFiles.filter((filename) => filename !== packagedRipgrep)
  if (hasBrowserName) {
    verifyFile(
      join(resourcesDir, ...browserResourcePath.split('/')),
      requireSha256(targetManifest.browserSha256, `${target} browserSha256`),
      `${target} browser`
    )
    if (!packagedBrowser) {
      inventory.push(browserName)
    }
  }
  requireExactNames(listFiles(targetDir), inventory, `${target} file inventory`)
}

/** `targets` narrows the inventory for a CI-only partial template; packaging checks them all. */
function verifyPackagedMurcottdTemplate(resourcesDir, targets = MURCOTTD_TEMPLATE_TARGETS) {
  const templateDir = join(resourcesDir, 'murcottd-template')
  const manifest = requireRecord(readManifest(templateDir), 'manifest')
  if (![TEMPLATE_SCHEMA_VERSION, 4, 5, 6].includes(manifest.schemaVersion)) {
    throw new Error(
      `[verify-packaged-murcottd-template] manifest schemaVersion must be ${TEMPLATE_SCHEMA_VERSION}, 4, 5, or 6`
    )
  }
  const standalone = manifest.schemaVersion === 6 && manifest.runtime === 'standalone-bun'
  if (manifest.schemaVersion === 6) {
    if (manifest.runtime !== 'standalone-bun') {
      throw new Error(
        '[verify-packaged-murcottd-template] schemaVersion 6 requires runtime "standalone-bun"'
      )
    }
  } else if (manifest.runtime !== undefined && manifest.runtime !== 'node') {
    throw new Error(
      `[verify-packaged-murcottd-template] schemaVersion ${String(manifest.schemaVersion)} does not support runtime ${String(manifest.runtime)}`
    )
  }
  const packagedCommonPaths = readPackagedCommonPaths(manifest)
  const commonSha256 = requireRecord(manifest.commonSha256, 'commonSha256')
  const resolveCommonPath = (filename) => {
    const { resourceRelPath, isShared } = resolveMurcottdTemplateCommonResourcePath(
      filename,
      packagedCommonPaths
    )
    if (isShared && existsSync(join(templateDir, ...filename.split('/')))) {
      throw new Error(
        `[verify-packaged-murcottd-template] duplicate common file still on disk: ${filename}`
      )
    }
    return join(resourcesDir, ...resourceRelPath.split('/'))
  }
  const pageManifest = resolveCommonPath(MURCOTTD_MOBILE_WEB_MANIFEST)
  verifyFile(
    pageManifest,
    requireSha256(
      commonSha256[MURCOTTD_MOBILE_WEB_MANIFEST],
      `${MURCOTTD_MOBILE_WEB_MANIFEST} checksum`
    ),
    MURCOTTD_MOBILE_WEB_MANIFEST
  )
  const mobileWebAssets = murcottdMobileWebAssetFilenames(readFileSync(pageManifest, 'utf8'))
  const commonFilenames = standalone
    ? murcottdStandaloneTemplateCommonFilenames(mobileWebAssets)
    : murcottdTemplateCommonFilenames(mobileWebAssets)
  requireExactNames(Object.keys(commonSha256), commonFilenames, 'common manifest inventory')
  const commonSet = new Set(commonFilenames)
  for (const filename of Object.keys(packagedCommonPaths)) {
    if (!commonSet.has(filename)) {
      throw new Error(
        `[verify-packaged-murcottd-template] packagedCommonPaths references unknown common file: ${filename}`
      )
    }
  }
  for (const filename of commonFilenames) {
    verifyFile(
      resolveCommonPath(filename),
      requireSha256(commonSha256[filename], `${filename} checksum`),
      filename
    )
  }

  const manifestTargets = requireRecord(manifest.targets, 'targets')
  // Compat targets (design D6 rung B) are optional: a build without the compat slot omits them.
  const compatTargets = COMPAT_SERVER_TARGETS.filter((target) =>
    Object.hasOwn(manifestTargets, target)
  )
  const expectedTargets = [...targets, ...compatTargets]
  requireExactNames(Object.keys(manifestTargets), expectedTargets, 'target manifest inventory')
  requireExactNames(
    readdirSync(join(templateDir, MURCOTTD_TEMPLATE_TARGETS_DIR)),
    expectedTargets,
    'target directory inventory'
  )
  for (const target of expectedTargets) {
    verifyTarget(
      resourcesDir,
      templateDir,
      target,
      manifestTargets[target],
      manifest.schemaVersion,
      standalone
    )
  }
  if (Object.hasOwn(manifest, 'targetAliases')) {
    if (!standalone) {
      throw new Error(
        '[verify-packaged-murcottd-template] targetAliases requires schemaVersion 6 standalone-bun'
      )
    }
    const aliases = requireRecord(manifest.targetAliases, 'targetAliases')
    for (const [alias, canonical] of Object.entries(aliases)) {
      if (
        typeof canonical !== 'string' ||
        Object.hasOwn(manifestTargets, alias) ||
        !Object.hasOwn(manifestTargets, canonical)
      ) {
        throw new Error(
          `[verify-packaged-murcottd-template] invalid targetAliases entry ${alias} -> ${String(canonical)}`
        )
      }
      if (alias === 'linux-x64-glibc217') {
        if (canonical !== 'linux-x64-glibc') {
          throw new Error(
            `[verify-packaged-murcottd-template] linux-x64-glibc217 must alias linux-x64-glibc, got ${canonical}`
          )
        }
        if (process.platform === 'linux') {
          verifyLinuxGlibcFloor(join(templateDir, MURCOTTD_TEMPLATE_TARGETS_DIR, canonical), {
            targetArch: 'x64',
            glibcFloor: COMPAT_SLOT_GLIBC_FLOOR
          })
        }
      }
    }
  }
  console.log(
    `[verify-packaged-murcottd-template] OK — verified ${expectedTargets.length} ${standalone ? 'standalone Bun' : 'Node'} targets`
  )
}

module.exports = {
  TEMPLATE_SCHEMA_VERSION,
  listMurcottdTemplateResourcePaths,
  verifyPackagedMurcottdTemplate
}
