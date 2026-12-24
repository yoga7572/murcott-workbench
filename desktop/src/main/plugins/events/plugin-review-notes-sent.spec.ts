import { describe, expect, it, vi } from 'vitest'
import type { PluginEventName } from '../../../shared/plugins/contributions/plugin-event-contribution'
import type { PluginCapabilityKind } from '../../../shared/plugins/capabilities/plugin-capabilities'
import { deliverPluginEvent } from './plugin-event-delivery'
import { testPluginManifest } from '../plugin-service.test-fixture'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'

const event = 'review.notes.sent' as PluginEventName
const payload = {
  workspaceId: 'folder:demo',
  notes: [
    { id: 'n1', filePath: 'src/a.ts', startLine: 2, lineNumber: 3, body: 'One', source: 'diff' },
    {
      id: 'n2',
      filePath: 'src/b.md',
      startLine: null,
      lineNumber: 8,
      body: 'Two',
      source: 'markdown'
    }
  ]
}

function plugin(id: string, subscribed: boolean): ValidDiscoveredPlugin {
  const manifest = testPluginManifest({
    id,
    main: 'worker.js',
    capabilities: [{ kind: 'workspace:read' }]
  })
  // Feed the existing delivery path a subscription independent of manifest parsing,
  // so the test exercises projection and grant filtering even on the old host.
  manifest.contributes.events = subscribed ? [{ on: event }] : []
  return {
    pluginKey: 'samples.' + id,
    rootDir: '/sample/' + id,
    manifest,
    consentFingerprint: 'fixture',
    contentHash: null,
    isDev: false
  }
}

describe('review notes plugin delivery', () => {
  it('delivers the projected batch only to approved subscribed workers with workspace:read', async () => {
    const good = plugin('good', true)
    const denied = plugin('denied', true)
    const unsubscribed = plugin('unsubscribed', false)
    const unapproved = plugin('unapproved', true)
    const deliverEvent = vi.fn()
    const ensureWorker = vi.fn(async () => ({ deliverEvent }) as unknown as PluginWorkerHandle)
    deliverPluginEvent({
      event,
      payload,
      plugins: () => [good, denied, unsubscribed, unapproved],
      isRuntimeApproved: (p) => p !== unapproved,
      grantedCapabilities: (key) =>
        (key === denied.pluginKey ? ['agent:read'] : ['workspace:read']) as PluginCapabilityKind[],
      ensureWorker,
      logWarning: () => vi.fn()
    })
    await vi.waitFor(() => expect(deliverEvent).toHaveBeenCalledExactlyOnceWith(event, payload))
    expect(ensureWorker).toHaveBeenCalledExactlyOnceWith(good)
  })
})
