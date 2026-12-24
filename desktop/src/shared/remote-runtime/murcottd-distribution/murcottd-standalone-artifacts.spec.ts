import { expect, it } from 'vitest'
import {
  MURCOTTD_LAUNCHER_FILENAME,
  MURCOTTD_NATIVE_CHAT_VISUALS_ARTIFACTS,
  MURCOTTD_RIPGREP_LICENSE_ARTIFACTS,
  MURCOTTD_SERVER_ENTRY_FILENAME,
  MURCOTTD_WINDOWS_REGISTRY_FILENAME,
  murcottdArtifactFilenames,
  murcottdRipgrepArtifact,
  murcottdTemplateCommonFilenames,
  murcottdTemplatePackagedRipgrep
} from './murcottd-artifacts'
import {
  murcottdStandaloneTargetNativeArtifacts,
  murcottdStandaloneTemplateCommonFilenames
} from './murcottd-standalone-artifacts'

function rootWorkerEntries(filenames: string[]): string[] {
  return filenames.filter((name) => !name.includes('/') && name.endsWith('.js')).sort()
}

// A misnamed or missing entry here only surfaces as "entry not found" when a worker
// first spawns on a remote host (#54917: the list named computer-use-sidecar-entry.js,
// which no build emits; the bundles emit computer-sidecar.js).
it('standalone slots ship exactly the Node slots’ worker entries', () => {
  const nodeWorkers = rootWorkerEntries(murcottdTemplateCommonFilenames([])).filter(
    // The compiled murcottd binary replaces the launcher and server bundles.
    (name) => name !== MURCOTTD_LAUNCHER_FILENAME && name !== MURCOTTD_SERVER_ENTRY_FILENAME
  )
  expect(rootWorkerEntries(murcottdStandaloneTemplateCommonFilenames([]))).toEqual(nodeWorkers)
})

// The build stages resources/licenses/ripgrep verbatim; a stale name here (the list
// used to declare ripgrep/licenses/COPYING) breaks full artifact hashing at build time.
it('standalone slots list exactly the staged ripgrep license files', () => {
  expect(
    murcottdStandaloneTemplateCommonFilenames([]).filter((name) =>
      name.startsWith('ripgrep/licenses/')
    )
  ).toEqual([...MURCOTTD_RIPGREP_LICENSE_ARTIFACTS])
})

// Same staging, same risk: the list used to declare native-chat-visuals/*.png files
// that no longer exist in resources/native-chat-visuals.
it('standalone slots list exactly the staged native-chat-visuals files', () => {
  expect(
    murcottdStandaloneTemplateCommonFilenames([]).filter((name) =>
      name.startsWith('native-chat-visuals/')
    )
  ).toEqual([...MURCOTTD_NATIVE_CHAT_VISUALS_ARTIFACTS])
})

// Desktop packaging deduplicates ripgrep in every template; a schema-6 standalone
// manifest must stay referenceable or the post-compaction verify refuses the app.
it('accepts packaged ripgrep references for schema 5 and standalone schema 6', () => {
  for (const schemaVersion of [5, 6]) {
    expect(murcottdTemplatePackagedRipgrep(schemaVersion, 'darwin-arm64', true)).toBe(
      murcottdRipgrepArtifact('darwin-arm64')
    )
  }
  expect(() => murcottdTemplatePackagedRipgrep(3, 'darwin-arm64', true)).toThrow(
    /Invalid packaged ripgrep/
  )
})

// Its readers (WSL install check, managed policy, PATH) only resolve the staged binding in a slot.
it('every Windows slot carries the registry binding, so a build or install without it fails', () => {
  for (const target of ['win32-x64', 'win32-arm64']) {
    expect(murcottdArtifactFilenames(target, [])).toContain(MURCOTTD_WINDOWS_REGISTRY_FILENAME)
    expect(murcottdStandaloneTargetNativeArtifacts(target)).toContain(
      MURCOTTD_WINDOWS_REGISTRY_FILENAME
    )
  }
  expect(murcottdArtifactFilenames('linux-x64-glibc', [])).not.toContain(
    MURCOTTD_WINDOWS_REGISTRY_FILENAME
  )
})
