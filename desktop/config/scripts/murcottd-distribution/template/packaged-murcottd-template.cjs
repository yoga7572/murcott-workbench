// Desktop deployment template ships JS/addons for every target, with no Node runtime (D2); SSH/managed deployments materialize its slots.
// Reseal SignPath-modified binaries: node config/scripts/packaged-murcottd-template.cjs --reseal-signed <appDir> <signedListFile>.
const { createHash } = require('node:crypto')
const {
  closeSync,
  existsSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  renameSync,
  writeFileSync
} = require('node:fs')
const { basename, join, relative, resolve, sep } = require('node:path')
const {
  MURCOTTD_CLI_PACKAGE_FILENAME,
  MURCOTTD_TEMPLATE_MANIFEST_FILENAME,
  MURCOTTD_TEMPLATE_TARGETS_DIR
} = require('../../../../src/shared/remote-runtime/murcottd-distribution/murcottd-artifacts.ts')
const { verifyPackagedMurcottdTemplate } = require('./verify-packaged-murcottd-template.cjs')
const {
  compactPackagedMurcottdRipgrep,
  resealSignedDarwinPackagedRipgrep,
  resealSignedPackagedRipgrep
} = require('./compact-packaged-murcottd-ripgrep.cjs')
const { compactPackagedMurcottdTemplate } = require('./compact-packaged-murcottd-template.cjs')
const {
  referencePackagedMurcottdBrowser,
  resealSignedPackagedBrowser
} = require('./packaged-murcottd-browser.cjs')

const MURCOTTD_TEMPLATE_RESOURCE_DIR = 'murcottd-template'
const murcottdTemplateExtraResource = {
  from: 'out/murcottd-template',
  to: MURCOTTD_TEMPLATE_RESOURCE_DIR
}
// Why a second entry: electron-builder's copy filter always drops a source's root node_modules.
const murcottdTemplateNodeModulesExtraResource = {
  from: `${murcottdTemplateExtraResource.from}/node_modules`,
  to: `${MURCOTTD_TEMPLATE_RESOURCE_DIR}/node_modules`
}
// Exclude whole tree from automatic codesign (ELF/PE); afterPack signs darwin files and reseals their hashes before app signing.
const murcottdTemplateMacSignIgnore = ['/murcottd-template/']

/** Only the murcottd server binary gets the app entitlements; template helpers sign with defaults. */
function murcottdTemplateMacEntitlements(binaryPath, appEntitlementsPath) {
  return basename(binaryPath) === 'murcottd' ? appEntitlementsPath : undefined
}

// Mach-O thin (both byte orders, 32/64-bit) and fat headers.
const MACH_O_MAGICS = new Set(['feedface', 'feedfacf', 'cefaedfe', 'cffaedfe', 'cafebabe'])

/** Release packaging sets it; dev and local builds may ship without the template. */
function isMurcottdTemplateRequired(env = process.env) {
  return env.MURCOTT_REQUIRE_MURCOTTD_TEMPLATE === '1'
}

// Why: electron-builder only warns on a missing extraResources source.
function assertMurcottdTemplateBuilt(
  projectDir = join(__dirname, '../../..', '..'),
  env = process.env
) {
  const manifest = join(
    projectDir,
    murcottdTemplateExtraResource.from,
    MURCOTTD_TEMPLATE_MANIFEST_FILENAME
  )
  if (isMurcottdTemplateRequired(env) && !existsSync(manifest)) {
    throw new Error(
      `MURCOTT_REQUIRE_MURCOTTD_TEMPLATE=1 but ${manifest} is missing; download the merged template ` +
        'from the release template job, or build it with `pnpm build:murcottd-template`.'
    )
  }
}

function sha256(path) {
  return createHash('sha256').update(readFileSync(path)).digest('hex')
}

function writeFileAtomic(filePath, content) {
  const tempPath = `${filePath}.${process.pid}.tmp`
  writeFileSync(tempPath, content)
  renameSync(tempPath, filePath)
}

function stampPackagedMurcottdTemplateVersion(templateDir, version) {
  if (typeof version !== 'string' || version.length === 0) {
    return
  }
  const packageJsonPath = join(templateDir, ...MURCOTTD_CLI_PACKAGE_FILENAME.split('/'))
  const packageJson = JSON.parse(readFileSync(packageJsonPath, 'utf8'))
  if (packageJson.version === version) {
    return
  }
  // Temp-and-rename avoids mutating hard-linked files in out/murcottd-template.
  writeFileAtomic(packageJsonPath, `${JSON.stringify({ ...packageJson, version })}\n`)
  resealMurcottdTemplateManifest(templateDir, [MURCOTTD_CLI_PACKAGE_FILENAME])
}

function isMachO(path) {
  const fd = openSync(path, 'r')
  try {
    const header = Buffer.alloc(4)
    return readSync(fd, header, 0, 4, 0) === 4 && MACH_O_MAGICS.has(header.toString('hex'))
  } finally {
    closeSync(fd)
  }
}

/** Template-relative paths of the darwin targets' Mach-O files, which macOS signing rewrites. */
function findMurcottdTemplateMachOFiles(templateDir) {
  const targetsDir = join(templateDir, MURCOTTD_TEMPLATE_TARGETS_DIR)
  return readdirSync(targetsDir)
    .filter((target) => target.startsWith('darwin-'))
    .flatMap((target) =>
      readdirSync(join(targetsDir, target), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile() && isMachO(join(entry.parentPath, entry.name)))
        .map((entry) =>
          relative(templateDir, join(entry.parentPath, entry.name)).split(sep).join('/')
        )
    )
    .sort()
}

// Reseal only signer-named files; verify all others against build hashes so resealing cannot launder unrelated changes.
function resealMurcottdTemplateManifest(templateDir, signedPaths) {
  const manifestPath = join(templateDir, MURCOTTD_TEMPLATE_MANIFEST_FILENAME)
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  for (const path of signedPaths) {
    const segments = path.split('/')
    const target =
      segments[0] === MURCOTTD_TEMPLATE_TARGETS_DIR ? manifest.targets?.[segments[1]] : undefined
    const filename = segments.slice(2).join('/')
    const digest = () => sha256(join(templateDir, ...segments))
    if (target?.files && Object.hasOwn(target.files, filename)) {
      const newDigest = digest()
      target.files[filename] = newDigest
      // Signing mutates `murcottd` / `murcottd.exe` bytes, so refresh `.build-hash` to match the signed binary.
      if (
        (filename === 'murcottd' || filename === 'murcottd.exe') &&
        Object.hasOwn(target.files, '.build-hash')
      ) {
        const buildHashPath = join(
          templateDir,
          MURCOTTD_TEMPLATE_TARGETS_DIR,
          segments[1],
          '.build-hash'
        )
        writeFileSync(buildHashPath, `${newDigest.slice(0, 16)}\n`)
        target.files['.build-hash'] = sha256(buildHashPath)
      }
    } else if (target && target.browserName === filename) {
      target.browserSha256 = digest()
    } else if (!target && Object.hasOwn(manifest.commonSha256 ?? {}, path)) {
      manifest.commonSha256[path] = digest()
    } else {
      throw new Error(`[packaged-murcottd-template] ${path} is not a template manifest entry`)
    }
  }
  writeFileAtomic(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
}

// Notarization requires Developer ID on nested Mach-O: afterPack signs, reseals and verifies exact shipped bytes.
async function finalizePackagedMurcottdTemplate(resourcesDir, options) {
  const { platform, version, env = process.env, signMacBinary } = options
  const templateDir = join(resourcesDir, MURCOTTD_TEMPLATE_RESOURCE_DIR)
  if (!existsSync(templateDir)) {
    if (isMurcottdTemplateRequired(env)) {
      throw new Error(`Packaged app is missing the murcottd deployment template: ${templateDir}`)
    }
    console.log('[packaged-murcottd-template] skipped: this build ships no murcottd template')
    return { signedDarwinRipgrep: false }
  }
  // Deduplicate byte-identical ripgrep (including darwin-*) before macOS signing rewrites Mach-O bytes.
  compactPackagedMurcottdRipgrep(resourcesDir)
  stampPackagedMurcottdTemplateVersion(templateDir, version)
  let signedDarwinRipgrep = false
  if (platform === 'darwin') {
    for (const rgArch of ['darwin-x64', 'darwin-arm64']) {
      const rgPath = join(resourcesDir, 'ripgrep', rgArch, 'rg')
      if (existsSync(rgPath)) {
        await signMacBinary(rgPath)
        signedDarwinRipgrep = true
      }
    }
    resealSignedDarwinPackagedRipgrep(resourcesDir)
    const machO = findMurcottdTemplateMachOFiles(templateDir)
    for (const path of machO) {
      await signMacBinary(join(templateDir, ...path.split('/')))
    }
    resealMurcottdTemplateManifest(templateDir, machO)
  }
  referencePackagedMurcottdBrowser(resourcesDir)
  compactPackagedMurcottdTemplate(resourcesDir)
  return { signedDarwinRipgrep }
}

/** `inner-signing-list.txt` lines are app-relative Windows paths; keep the template's. */
function resealSignedWindowsApp(appDir, signedListFile) {
  const prefix = `resources/${MURCOTTD_TEMPLATE_RESOURCE_DIR}/`
  const signedAppPaths = readFileSync(signedListFile, 'utf8')
    .split(/\r?\n/)
    .map((line) => line.trim().replaceAll('\\', '/'))
  const signed = signedAppPaths
    .filter((line) => line.startsWith(prefix))
    .map((line) => line.slice(prefix.length))
  const resourcesDir = join(appDir, 'resources')
  if (!existsSync(join(resourcesDir, MURCOTTD_TEMPLATE_RESOURCE_DIR))) {
    if (isMurcottdTemplateRequired()) {
      throw new Error(
        `Signed app is missing the murcottd deployment template under ${resourcesDir}`
      )
    }
    console.log(
      '[packaged-murcottd-template] skipped reseal: this build ships no murcottd template'
    )
    return
  }
  resealMurcottdTemplateManifest(join(resourcesDir, MURCOTTD_TEMPLATE_RESOURCE_DIR), signed)
  const signedResources = signedAppPaths
    .filter((path) => path.startsWith('resources/'))
    .map((path) => path.slice(10))
  resealSignedPackagedRipgrep(resourcesDir, signedResources)
  resealSignedPackagedBrowser(resourcesDir, signedResources)
  verifyPackagedMurcottdTemplate(resourcesDir)
  console.log(`[packaged-murcottd-template] resealed ${signed.length} signed template file(s)`)
}

module.exports = {
  MURCOTTD_TEMPLATE_RESOURCE_DIR,
  assertMurcottdTemplateBuilt,
  finalizePackagedMurcottdTemplate,
  findMurcottdTemplateMachOFiles,
  isMurcottdTemplateRequired,
  murcottdTemplateExtraResource,
  murcottdTemplateNodeModulesExtraResource,
  murcottdTemplateMacEntitlements,
  murcottdTemplateMacSignIgnore,
  resealMurcottdTemplateManifest,
  resealSignedWindowsApp,
  stampPackagedMurcottdTemplateVersion
}

if (require.main === module) {
  const [flag, appDir, signedListFile] = process.argv.slice(2)
  if (flag !== '--reseal-signed' || !appDir || !signedListFile) {
    console.error('usage: packaged-murcottd-template.cjs --reseal-signed <appDir> <signedListFile>')
    process.exit(2)
  }
  resealSignedWindowsApp(resolve(appDir), resolve(signedListFile))
}
