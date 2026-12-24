import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createBots } from '../../core/bots/registry.mjs'

export function fixture(t, options = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'bots-test-'))
  let n = 0, at = 100, bots
  const events = [], homesRoot = join(dir, 'homes'), db = join(dir, 'catalog.db')
  const deps = { db, homesRoot, emit: e => events.push(e), clock: () => ++at,
    ids: () => '10000000-0000-4000-8000-' + String(++n).padStart(12, '0'), ...options }
  const open = () => { bots = createBots(deps); return bots }
  const close = () => { if (bots) { bots.close(); bots = undefined } }
  t.after(() => { try { close() } finally { rmSync(dir, { recursive: true, force: true }) } })
  return { dir, deps, events, open, close, homesRoot, db }
}
