import { describe, expect, it } from 'vitest'
import {
  murcottRebaseMarkerFromResult,
  murcottRebaseMarkerIsRetired,
  murcottRebaseMarkerMatches,
  murcottRebaseMarkerMatchesCollisionHead
} from './murcott-rebase-marker'

describe('murcottRebaseMarkerIsRetired', () => {
  const marker = { branch: 'feature', upstreamOid: 'u1', state: 'done' as const }
  const noUpstreamOid = { hasUpstream: true, ahead: 0, behind: 0 }

  it('retires a done marker on a branch switch before the new upstream is known', () => {
    expect(murcottRebaseMarkerIsRetired(marker, 'other', noUpstreamOid)).toBe(true)
    expect(murcottRebaseMarkerIsRetired(marker, 'feature', noUpstreamOid)).toBe(false)
  })

  it('keeps a done marker through the paused rebase detached-HEAD reading Continue leaves behind', () => {
    expect(murcottRebaseMarkerIsRetired(marker, '', noUpstreamOid)).toBe(false)
    expect(murcottRebaseMarkerIsRetired(marker, '', undefined)).toBe(false)
  })

  it('retires an active marker on a detached HEAD, so it cannot match again on return', () => {
    expect(murcottRebaseMarkerIsRetired({ ...marker, state: 'active' }, '', noUpstreamOid)).toBe(
      true
    )
  })
})

describe('murcottRebaseMarkerMatches', () => {
  const diverged = { hasUpstream: true, ahead: 3, behind: 3, upstreamOid: 'u1' }
  const active = { branch: 'feature', upstreamOid: 'u1', state: 'active' as const, behind: 3 }

  it('keeps matching new local commits on top of the rebase', () => {
    expect(murcottRebaseMarkerMatches(active, 'feature', { ...diverged, ahead: 5 })).toBe(true)
  })

  // An external `git reset` at the same upstream tip changes how many upstream commits are missing,
  // and the remote may now hold real work: Pull must come back instead of a force push.
  it('retires once an external reset changes the behind count at the same upstream tip', () => {
    const reset = { ...diverged, ahead: 1, behind: 7 }
    expect(murcottRebaseMarkerMatches(active, 'feature', reset)).toBe(false)
    expect(murcottRebaseMarkerIsRetired(active, 'feature', reset)).toBe(true)
  })
})

describe('murcottRebaseMarkerMatchesCollisionHead', () => {
  const marker = murcottRebaseMarkerFromResult('feature', {
    integratedUpstreamOid: 'u1',
    headOid: 'h1'
  })
  const matchingStatus = {
    hasUpstream: true,
    ahead: 2,
    behind: 2,
    upstreamOid: 'u1',
    headOid: 'h1',
    hasPatchIdCollision: true
  }

  it('matches only when branch, upstream, divergence, and resulting HEAD all match', () => {
    expect(murcottRebaseMarkerMatchesCollisionHead(marker, 'feature', matchingStatus)).toBe(true)
    expect(murcottRebaseMarkerMatchesCollisionHead(null, 'feature', matchingStatus)).toBe(false)
    expect(
      murcottRebaseMarkerMatchesCollisionHead(
        murcottRebaseMarkerFromResult('feature', { integratedUpstreamOid: 'u1' }),
        'feature',
        matchingStatus
      )
    ).toBe(false)
  })

  it('falls back when local or remote tips move, without retiring a done marker on stale readings', () => {
    const movedLocal = { ...matchingStatus, headOid: 'h2' }
    const movedRemote = { ...matchingStatus, upstreamOid: 'u2' }
    expect(murcottRebaseMarkerMatchesCollisionHead(marker, 'feature', movedLocal)).toBe(false)
    expect(murcottRebaseMarkerMatchesCollisionHead(marker, 'feature', movedRemote)).toBe(false)
    expect(
      murcottRebaseMarkerMatchesCollisionHead(marker, 'feature', {
        ...matchingStatus,
        headOid: undefined
      })
    ).toBe(false)
    // Stale pre-refresh reading before HEAD updates does not retire a newly armed done marker.
    expect(marker).not.toBeNull()
    expect(murcottRebaseMarkerIsRetired(marker!, 'feature', movedLocal)).toBe(false)
  })
})
