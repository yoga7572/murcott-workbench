import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildTwinR2Keys,
  verifyAppUpdateYmlContent,
  verifyAsarPackageJson
} from './verify-windows-azure-twin.mjs'
import {
  readWindowsSigningProvider,
  stripNonWindowsSigningProvider
} from '../../../../src/main/telemetry/signing-provider'

const require = createRequire(import.meta.url)
const { buildElectronBuilderExtraMetadata } = require('./windows-pe-short-version.cjs')

const tempDirs = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

describe('verify-windows-azure-twin', () => {
  it('requires dual bridge publisherName list in packaged app-update.yml', () => {
    const dualYaml = [
      'owner: murcottapp',
      'repo: murcott',
      'provider: github',
      'releaseType: draft',
      'publisherName:',
      '  - SignPath Foundation',
      '  - Lovecast Inc. d/b/a Murcott'
    ].join('\n')
    expect(verifyAppUpdateYmlContent(dualYaml).publisherName).toEqual([
      'SignPath Foundation',
      'Lovecast Inc. d/b/a Murcott'
    ])

    const azureOnlyYaml = dualYaml.replace('  - SignPath Foundation\n', '')
    expect(() => verifyAppUpdateYmlContent(azureOnlyYaml)).toThrow(/publisherName mismatch/)
  })

  it('computes isolated R2 paths and rejects non-stable release tags', () => {
    expect(buildTwinR2Keys({ mode: 'release', tag: 'v1.4.311' })).toEqual({
      exeName: 'murcott-windows-setup.exe',
      versionedExeKey: 'releases/v1.4.311/azure/murcott-windows-setup.exe',
      latestExeKey: 'latest/azure/murcott-windows-setup.exe',
      versionedMetaKey: 'releases/v1.4.311/azure/release.json',
      latestMetaKey: 'latest/azure/release.json'
    })

    expect(buildTwinR2Keys({ mode: 'test', runId: '49252973114' })).toEqual({
      exeName: 'murcott-windows-setup.exe',
      versionedExeKey: 'test/azure-twin/49252973114/murcott-windows-setup.exe',
      latestExeKey: null,
      versionedMetaKey: 'test/azure-twin/49252973114/metadata.json',
      latestMetaKey: null
    })

    expect(() => buildTwinR2Keys({ mode: 'release', tag: 'v1.4.311-rc.1' })).toThrow(
      /non-stable release tag/
    )
  })

  it('round-trips build-time murcottSigningProvider metadata and strips spoofed caller values off Windows', async () => {
    const azureMeta = buildElectronBuilderExtraMetadata({
      packageVersion: '1.4.311',
      isWindowsBuild: true,
      windowsSigningProvider: 'azure'
    })
    expect(azureMeta.murcottSigningProvider).toBe('azure')
    expect(
      verifyAsarPackageJson(
        { version: '1.4.311', ...azureMeta },
        { expectedVersion: '1.4.311', expectedSigningProvider: 'azure' }
      ).murcottSigningProvider
    ).toBe('azure')

    expect(
      buildElectronBuilderExtraMetadata({
        packageVersion: '1.4.311',
        isWindowsBuild: true,
        windowsSigningProvider: 'signpath'
      }).murcottSigningProvider
    ).toBe('signpath')

    expect(
      buildElectronBuilderExtraMetadata({
        packageVersion: '1.4.311',
        isWindowsBuild: true
      }).murcottSigningProvider
    ).toBe('unsigned')

    expect(
      buildElectronBuilderExtraMetadata({
        packageVersion: '1.4.311',
        isWindowsBuild: false,
        windowsSigningProvider: 'azure'
      }).murcottSigningProvider
    ).toBeUndefined()

    expect(() =>
      buildElectronBuilderExtraMetadata({
        packageVersion: '1.4.311',
        isWindowsBuild: true,
        windowsSigningProvider: 'bogus'
      })
    ).toThrow(/Invalid MURCOTT_WINDOWS_SIGNING_PROVIDER/)

    const dir = mkdtempSync(join(tmpdir(), 'murcott-signing-provider-'))
    tempDirs.push(dir)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ murcottSigningProvider: 'azure' }))

    expect(await readWindowsSigningProvider({ platform: 'win32', appPath: dir })).toBe('azure')
    expect(await readWindowsSigningProvider({ platform: 'darwin', appPath: dir })).toBeUndefined()
    expect(await readWindowsSigningProvider({ platform: 'linux', appPath: dir })).toBeUndefined()

    writeFileSync(join(dir, 'package.json'), JSON.stringify({}))
    expect(await readWindowsSigningProvider({ platform: 'win32', appPath: dir })).toBe('unsigned')

    expect(
      'signing_provider' in stripNonWindowsSigningProvider({ signing_provider: 'azure' }, 'darwin')
    ).toBe(false)
    expect(
      'signing_provider' in stripNonWindowsSigningProvider({ signing_provider: 'azure' }, 'linux')
    ).toBe(false)
    expect(
      stripNonWindowsSigningProvider({ signing_provider: 'azure' }, 'win32').signing_provider
    ).toBe('azure')
  })
})
