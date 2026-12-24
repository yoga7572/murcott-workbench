import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  listMurcottdArtifactFilenames,
  readMurcottdArtifactIdentity
} from './murcottd-artifact-identity'
import { murcottdStandaloneArtifactFilenames } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-artifacts'
import { computeMurcottdFullVersion } from '../../../../config/scripts/murcottd-distribution/server-bundle/murcottd-artifact-version.mjs'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function seedStandaloneSlot(target: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'murcottd-standalone-identity-'))
  dirs.push(dir)
  for (const filename of murcottdStandaloneArtifactFilenames(target, null)) {
    const filePath = join(dir, filename)
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, filename === '.server-target' ? `${target}\n` : `content:${filename}\n`)
  }
  return dir
}

describe('standalone murcottd artifact identity without mobile-web/manifest.json', () => {
  it('enumerates CLI, workers, native helpers, and assets when mobile-web manifest is absent', async () => {
    const dir = seedStandaloneSlot('linux-x64-glibc')
    const filenames = await listMurcottdArtifactFilenames(dir)

    expect(filenames).toContain('murcottd')
    expect(filenames).toContain('out/cli/index.js')
    expect(filenames).toContain('out/package.json')
    expect(filenames).toContain('daemon-entry.js')
    expect(filenames).toContain('session-scanner-service-entry.js')
    expect(filenames).toContain('bin/murcott-terminal-host')
    expect(filenames).toContain('bin/murcott-sidecar')
    expect(filenames).toContain('bin/journal-file-lock')
    expect(filenames).toContain('bin/murcott-provider-exec')
    expect(filenames).toContain('ripgrep/linux-x64/rg')
    expect(filenames).not.toContain('out/mobile-web/manifest.json')
  })

  it('includes Windows addons and ConPTY files when mobile-web manifest is absent', async () => {
    const dir = seedStandaloneSlot('win32-x64')
    const filenames = await listMurcottdArtifactFilenames(dir)

    expect(filenames).toContain('murcottd.exe')
    expect(filenames).toContain('windows-process-tree.node')
    expect(filenames).toContain('windows-security.node')
    expect(filenames).toContain('windows-registry.node')
    expect(filenames).toContain('bin/murcott-shell.exe')
    expect(filenames).toContain('bin/conpty/conpty.dll')
    expect(filenames).toContain('bin/conpty/OpenConsole.exe')
  })

  it('matches computeMurcottdFullVersion and changes when a worker or CLI file changes', async () => {
    const dir = seedStandaloneSlot('darwin-arm64')
    const builtVersion = computeMurcottdFullVersion(dir, {
      target: 'darwin-arm64',
      agentBrowserFilename: null,
      standalone: true
    })
    const readVersion = await readMurcottdArtifactIdentity(dir)
    expect(readVersion).toBe(builtVersion)

    writeFileSync(join(dir, 'out/cli/index.js'), 'mutated-cli\n')
    const mutatedVersion = await readMurcottdArtifactIdentity(dir)
    expect(mutatedVersion).not.toBe(readVersion)
  })
})
