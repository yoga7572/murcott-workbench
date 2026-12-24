import type { Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { readNodeFileWithinLimit } from '../../shared/file-content/node-bounded-file-reader'
import { resolveHookCommandSourcePolicy } from '../../shared/workspace-setup/hooks/hook-command-source-policy'
import type { WorkspaceHookOwner } from '../../shared/workspace-setup/hooks/workspace-hook-owner'
import { parseMurcottYaml } from '../../shared/workspace-setup/murcott-yaml'
import { MAX_MURCOTT_YAML_BYTES } from '../../shared/workspace-setup/murcott-yaml-file-limit'
import type { MurcottHooks } from '../../shared/workspace-setup/murcott-yaml-hook-types'
import { getEffectiveHooksFromConfig } from './effective-hook-config'
import { murcottYamlPath } from './murcott-yaml-path'

const MAX_CACHED_MURCOTT_YAML_ENTRIES = 128

const cachedMurcottYamlHooks = new Map<
  string,
  { fingerprint: string; hooks: MurcottHooks | null }
>()
const inFlightMurcottYamlLoads = new Map<string, Promise<MurcottHooks | null>>()

const statFingerprint = (s: Stats): string => `${s.mtimeMs}:${s.ctimeMs}:${s.size}:${s.ino}`

function rememberMurcottYamlHooks(
  path: string,
  fingerprint: string,
  hooks: MurcottHooks | null
): void {
  cachedMurcottYamlHooks.delete(path)
  cachedMurcottYamlHooks.set(path, { fingerprint, hooks })
  if (cachedMurcottYamlHooks.size > MAX_CACHED_MURCOTT_YAML_ENTRIES) {
    const oldest = cachedMurcottYamlHooks.keys().next().value
    if (oldest !== undefined) {
      cachedMurcottYamlHooks.delete(oldest)
    }
  }
}

export async function loadHooksAsync(repoPath: string): Promise<MurcottHooks | null> {
  const yamlPath = murcottYamlPath(repoPath)
  let fileStats: Stats
  try {
    fileStats = await stat(yamlPath)
  } catch {
    cachedMurcottYamlHooks.delete(yamlPath)
    return null
  }
  if (!fileStats.isFile() || fileStats.size > MAX_MURCOTT_YAML_BYTES) {
    cachedMurcottYamlHooks.delete(yamlPath)
    return null
  }
  const fingerprint = statFingerprint(fileStats)
  const cached = cachedMurcottYamlHooks.get(yamlPath)
  if (cached?.fingerprint === fingerprint) {
    rememberMurcottYamlHooks(yamlPath, cached.fingerprint, cached.hooks)
    return cached.hooks
  }
  // Key pending loads by path + stat fingerprint so edits during an in-flight read never serve stale hooks.
  const loadKey = `${yamlPath}\0${fingerprint}`
  const pending = inFlightMurcottYamlLoads.get(loadKey)
  if (pending) {
    return pending
  }
  const load = readNodeFileWithinLimit(yamlPath, MAX_MURCOTT_YAML_BYTES, { regularFileOnly: true })
    .then(({ buffer, stats: readStats }) => {
      const hooks = parseMurcottYaml(buffer.toString('utf-8'))
      rememberMurcottYamlHooks(yamlPath, statFingerprint(readStats), hooks)
      return hooks
    })
    .catch(() => {
      cachedMurcottYamlHooks.delete(yamlPath)
      return null
    })
    .finally(() => {
      if (inFlightMurcottYamlLoads.get(loadKey) === load) {
        inFlightMurcottYamlLoads.delete(loadKey)
      }
    })
  inFlightMurcottYamlLoads.set(loadKey, load)
  return load
}

export async function hasEffectiveArchiveScriptAsync(
  repo: WorkspaceHookOwner,
  worktreePath?: string,
  options: { canReadFilesystem?: () => Promise<boolean> } = {}
): Promise<boolean> {
  const localArchive = repo.hookSettings?.scripts.archive?.trim()
  const policy = resolveHookCommandSourcePolicy(repo.hookSettings?.commandSourcePolicy, {
    hasLocalScript: Boolean(localArchive)
  })
  if (policy === 'local-only') {
    return Boolean(localArchive)
  }
  if (policy === 'run-both' && localArchive) {
    return true
  }
  if (options.canReadFilesystem && !(await options.canReadFilesystem())) {
    return false
  }
  const yamlHooks = await loadHooksAsync(worktreePath ?? repo.path)
  return Boolean(getEffectiveHooksFromConfig(repo, yamlHooks)?.scripts.archive)
}
