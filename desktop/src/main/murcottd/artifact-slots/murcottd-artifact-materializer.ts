import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { chmod, copyFile, mkdir, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { removeTree } from '../../../shared/file-write/windows-transient-lock-removal'
import { renameFileWithWindowsRetryAsync } from '../../../shared/file-write/windows-retry-file-operations'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  MURCOTTD_MOBILE_WEB_DIR,
  MURCOTTD_MOBILE_WEB_MANIFEST,
  MURCOTTD_NODE_RUNTIME_MARKER_FILENAME,
  MURCOTTD_SERVER_TARGET_FILENAME,
  MURCOTTD_TEMPLATE_MANIFEST_FILENAME,
  MURCOTTD_TEMPLATE_TARGETS_DIR,
  MURCOTTD_VERSION_FILENAME,
  compareCodeUnits,
  isMurcottdMobileWebAssetPath
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import {
  pinnedNodeRuntimeAsset,
  type NodeRuntimeTarget
} from '../../../shared/node-runtime/node-runtime-pin'
import { findMurcottdCachePath } from '../../node-runtime/murcottd-cache-path'
import type { PinnedRuntimeMaterializeOptions } from '../../node-runtime/pinned-runtime-materializer'
import {
  readMurcottdArtifactVerificationRecord,
  type MurcottdArtifactVerificationRecord
} from './murcottd-artifact-verification-record'
import { murcottdArtifactSlotName } from './murcottd-artifact-slot-name'
import {
  recordedSlotFromSignatures,
  rememberVerification,
  sameHashes,
  slotMatchesRecord,
  verifiedArtifactIdentity,
  verifyCompleteArtifact
} from './murcottd-artifact-source-verification'
import {
  resolveExpectedTemplateSha256,
  resolveTemplateArtifactSources
} from './murcottd-template-sources'
import {
  isStandaloneBunTemplateManifest,
  MurcottdTemplateManifestSchema,
  resolveManifestTarget,
  type MurcottdTemplateManifest
} from './murcottd-template-manifest'
import { MurcottdArtifactsUnavailableError } from '../diagnostics/murcottd-host-unavailable'

type MaterializeOptions = PinnedRuntimeMaterializeOptions & {
  templateDir?: string
  cacheRoot?: string
  /** WSL wake only: trust recorded stat signatures instead of rehashing bytes. */
  trustVerificationRecord?: boolean
}

const materializations = new Map<string, Promise<string>>()
// Retain handed-out slots: concurrent deployments may still be reading them.
const materializedVersions = new Set<string>()
// Callers that trust no record on disk (SSH, local serve) remember what this process hashed.
const processVerificationRecords = new Map<string, MurcottdArtifactVerificationRecord>()

export function materializedMurcottdArtifactVersions(): ReadonlySet<string> {
  return materializedVersions
}

/** Reference the runtime separately from the verified slot. */
export async function materializeMurcottdArtifact(
  target: NodeRuntimeTarget,
  options: MaterializeOptions = {}
): Promise<string> {
  options.signal?.throwIfAborted()
  const templateDir = options.templateDir ?? resolveMurcottdTemplateDir()
  const cacheRoot =
    options.cacheRoot ?? join(getAppEnvironment().getPath('userData'), 'murcottd-artifacts')
  const trustVerificationRecord = options.trustVerificationRecord === true
  // SSH/local callers must not join fills that trust verification records.
  const key = `${templateDir}\0${cacheRoot}\0${target}\0${trustVerificationRecord}`
  const existing = materializations.get(key)
  if (existing) {
    return waitForPromiseWithSignal(existing, options.signal)
  }
  // Cancellation detaches one caller; the bounded cache fill still serves other deployments.
  const pending = assembleMurcottdArtifact({
    templateDir,
    cacheRoot,
    target,
    trustVerificationRecord
  }).finally(() => materializations.delete(key))
  materializations.set(key, pending)
  return waitForPromiseWithSignal(pending, options.signal)
}

export async function assembleMurcottdArtifact(args: {
  templateDir: string
  cacheRoot: string
  target: NodeRuntimeTarget
  manifest?: MurcottdTemplateManifest
  now?: () => number
  /** Disabled for SSH/local serve: no record on disk, only what this process already hashed. */
  trustVerificationRecord?: boolean
}): Promise<string> {
  const trust = args.trustVerificationRecord === true
  const manifest = args.manifest ?? (await readTemplateManifest(args.templateDir))
  const mobileWebAssets = templateMobileWebAssets(manifest)
  const sources = resolveTemplateArtifactSources(
    args.templateDir,
    args.target,
    manifest,
    mobileWebAssets
  )
  const expected = resolveExpectedTemplateSha256(args.target, manifest, mobileWebAssets)
  const targetRoot = join(args.cacheRoot, args.target)
  const nowMs = (args.now ?? Date.now)()
  const record = trust
    ? await readMurcottdArtifactVerificationRecord(targetRoot)
    : (processVerificationRecords.get(targetRoot) ?? null)
  const identity = await verifiedArtifactIdentity(sources, expected, record, nowMs)
  const remember = (slot: Parameters<typeof rememberVerification>[3]): Promise<void> =>
    trust
      ? rememberVerification(targetRoot, record, identity, slot)
      : rememberVerification(targetRoot, record, identity, slot, async (root, next) => {
          processVerificationRecords.set(root, next)
        })
  await verifyTemplateMarkers(args.templateDir, args.target, manifest)
  const { fullVersion, sourceHashes } = identity
  const recordedSlot =
    record && record.contentDigest === identity.contentDigest && sameHashes(record, sourceHashes)
      ? record.slot
      : null
  let verifiedSlot: MurcottdArtifactVerificationRecord['slot'] = null
  const cached = await findMurcottdCachePath(
    (attempt) => join(targetRoot, murcottdArtifactSlotName(fullVersion, attempt)),
    async (path) => {
      if (await slotMatchesRecord(path, fullVersion, sources, recordedSlot, nowMs)) {
        verifiedSlot = recordedSlot
        return true
      }
      const signatures = await verifyCompleteArtifact(
        path,
        fullVersion,
        sources,
        sourceHashes,
        nowMs
      )
      if (!signatures) {
        return false
      }
      verifiedSlot = recordedSlotFromSignatures(path, sources, signatures)
      return true
    }
  )
  const targetDir = cached.path
  materializedVersions.add(fullVersion)
  if (cached.verified) {
    const now = new Date()
    await utimes(targetDir, now, now).catch(() => undefined)
    await remember(verifiedSlot)
    return targetDir
  }
  await mkdir(targetRoot, { recursive: true })
  const stagingDir = join(targetRoot, `.staging-${process.pid}-${randomUUID()}`)
  try {
    for (const source of sources) {
      const destination = join(stagingDir, source.filename)
      await mkdir(dirname(destination), { recursive: true })
      await copyFile(source.path, destination)
      if (source.executable && !args.target.startsWith('win32-')) {
        await chmod(destination, 0o755)
      }
    }
    await writeFile(join(stagingDir, MURCOTTD_VERSION_FILENAME), `${fullVersion}\n`, {
      mode: 0o600
    })
    const verify = (dir: string) =>
      verifyCompleteArtifact(dir, fullVersion, sources, sourceHashes, nowMs)
    if (!(await verify(stagingDir))) {
      throw new Error('Murcottd artifact sources changed while copying')
    }
    let firstAttempt = true
    try {
      await renameFileWithWindowsRetryAsync(
        stagingDir,
        targetDir,
        async () => {
          if (firstAttempt) {
            firstAttempt = false
            return true
          }
          // Another writer may have won or a scanner may have changed staging during backoff.
          if (await verify(targetDir)) {
            return false
          }
          if (!(await verify(stagingDir))) {
            throw new Error('Murcottd artifact changed before retrying publication')
          }
          return true
        },
        { attempts: 3 }
      )
    } catch (error) {
      if (!(await verify(targetDir))) {
        throw new Error(`Murcottd artifact cache entry is unavailable or corrupted: ${targetDir}`, {
          cause: error
        })
      }
    }
    // Fresh copies are unsettled, so the next launch must hash again.
    await remember(null)
    return targetDir
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch((error: unknown) => {
      if (process.platform !== 'win32') {
        throw error
      }
      // A locked private copy must not delay or mask a verified competing publication.
      void removeTree(stagingDir).catch((cause: unknown) =>
        console.warn('[murcottd] Could not remove staging directory', cause)
      )
    })
  }
}

/** Read asset names from the verified template manifest without extra WSL-wake file reads. */
function templateMobileWebAssets(manifest: MurcottdTemplateManifest): string[] {
  const prefix = `${MURCOTTD_MOBILE_WEB_DIR}/`
  const assets = Object.keys(manifest.commonSha256).filter(
    (filename) => filename.startsWith(prefix) && filename !== MURCOTTD_MOBILE_WEB_MANIFEST
  )
  // Asset names become slot copy destinations; reject paths that escape.
  const unsafe = assets.find(
    (filename) => !isMurcottdMobileWebAssetPath(filename.slice(prefix.length))
  )
  if (unsafe) {
    throw new Error(`Packaged murcottd template names an unsafe page asset: ${unsafe}`)
  }
  return assets.sort(compareCodeUnits)
}

async function readTemplateManifest(templateDir: string): Promise<MurcottdTemplateManifest> {
  return MurcottdTemplateManifestSchema.parse(
    JSON.parse(await readFile(join(templateDir, MURCOTTD_TEMPLATE_MANIFEST_FILENAME), 'utf8'))
  )
}

async function verifyTemplateMarkers(
  templateDir: string,
  target: NodeRuntimeTarget,
  manifest: MurcottdTemplateManifest
): Promise<void> {
  const resolvedTarget = resolveManifestTarget(manifest, target)
  const targetDir = join(templateDir, MURCOTTD_TEMPLATE_TARGETS_DIR, resolvedTarget)
  if (
    (await readFile(join(targetDir, MURCOTTD_SERVER_TARGET_FILENAME), 'utf8')).trim() !==
    resolvedTarget
  ) {
    throw new Error(`Packaged murcottd template target identity does not match ${resolvedTarget}`)
  }
  if (isStandaloneBunTemplateManifest(manifest)) {
    return
  }
  // Match this client’s runtime pin: it is the runtime the client will upload.
  const runtimeReference = await readFile(
    join(targetDir, MURCOTTD_NODE_RUNTIME_MARKER_FILENAME),
    'utf8'
  )
  if (runtimeReference.trim() !== pinnedNodeRuntimeAsset(target).executableSha256) {
    throw new Error(`Packaged murcottd template ${target} does not reference the pinned Node`)
  }
}

export function getMurcottdTemplateCandidates(): string[] {
  const candidates: string[] = []
  if (process.env.MURCOTT_MURCOTTD_TEMPLATE_PATH) {
    candidates.push(process.env.MURCOTT_MURCOTTD_TEMPLATE_PATH)
  }
  if (process.resourcesPath) {
    candidates.push(join(process.resourcesPath, 'murcottd-template'))
  }
  const appPath = getAppEnvironment().getAppPath()
  candidates.push(
    join(appPath, 'out', 'murcottd-template'),
    join(appPath, 'resources', 'murcottd-template')
  )
  return [...new Set(candidates)]
}

export function hasMurcottdTemplate(): boolean {
  return getMurcottdTemplateCandidates().some((candidate) => existsSync(candidate))
}

function resolveMurcottdTemplateDir(): string {
  const found = getMurcottdTemplateCandidates().find((candidate) => existsSync(candidate))
  if (!found) {
    throw new MurcottdArtifactsUnavailableError(
      'The packaged murcottd deployment template is missing'
    )
  }
  return found
}

export function resetMurcottdArtifactMaterializationsForTests(): void {
  materializations.clear()
  processVerificationRecords.clear()
}
