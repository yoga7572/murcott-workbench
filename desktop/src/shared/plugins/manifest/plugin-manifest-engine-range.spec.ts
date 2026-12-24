import { describe, expect, it } from 'vitest'
import { createLocalBuildVersion } from '../../../../config/scripts/desktop-distribution/macos/build-mac-local.mjs'
import { satisfiesMurcottEngineRange } from './plugin-manifest-engine-range'

describe('satisfiesMurcottEngineRange', () => {
  it('gates a macOS local build as the version it was built from', () => {
    const localRelease = createLocalBuildVersion('1.4.311', 1_781_000_000_000, 'bda2c8df679a')
    expect(satisfiesMurcottEngineRange(localRelease, '>=1.4.311')).toBe(true)
    expect(satisfiesMurcottEngineRange(localRelease, '>=1.4.312')).toBe(false)

    const localPrerelease = createLocalBuildVersion('1.4.311-rc.2', 1_781_000_000_000, 'bda2c8df')
    expect(satisfiesMurcottEngineRange(localPrerelease, '>=1.4.310')).toBe(true)
    expect(satisfiesMurcottEngineRange(localPrerelease, '>=1.4.311')).toBe(false)
  })

  it('keeps published prereleases below their release', () => {
    expect(satisfiesMurcottEngineRange('1.4.311', '>=1.4.311')).toBe(true)
    expect(satisfiesMurcottEngineRange('1.4.311+build.7', '>=1.4.311')).toBe(true)
    expect(satisfiesMurcottEngineRange('1.4.311-rc.1', '>=1.4.311')).toBe(false)
    expect(satisfiesMurcottEngineRange('1.4.311-hourly.1781000000', '>=1.4.311')).toBe(false)
    expect(satisfiesMurcottEngineRange('1.4.311-local', '>=1.4.311')).toBe(false)
  })
})
