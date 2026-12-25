import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openTabBook } from '../../core/pane/tabs.mjs'
import { backend } from './backend.mjs'

// Only the book goes away between starts; the test controls the backend's inventory.
export async function restartWorld(t) {
  const dir = await mkdtemp(join(tmpdir(), 'pane-restart-')), terminals = backend()
  const starts = [], left = [], registered = [], launches = []
  let n = 0, book = null
  const create = terminals.create
  terminals.create = async spec => { starts.push(structuredClone(spec)); return create(spec) }
  const opts = { path: join(dir, 'pane.db'), terminals, clock: () => 71, ids: () => String(++n),
    resolveCwd: () => dir, shell: () => ['/bin/sh', '-l'], agents: {
      status: () => null, left: id => left.push(id), start: ({open}) => registered.push(open),
      launch({id}, make) { launches.push(id); return make({ argv: ['/fixture/cli'], env: { SEAT: id } }) }
    } }
  async function open(extra) { book?.close(); book = null; book = await openTabBook({ ...opts, ...extra }) }
  t.after(async () => { book?.close(); await rm(dir, { recursive: true, force: true }) })
  await open()
  return { dir, starts, terminals, left, registered, launches, opts, open, get b() { return book } }
}
