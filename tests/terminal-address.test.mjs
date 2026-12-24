import test from 'node:test'
import assert from 'node:assert/strict'
import { open } from '../core/terminal/herdr.mjs'

// The Core numbers terminals t1…t9, t1a…: the twentieth is t1b. Found on a real Core (lane T3).
test('a terminal whose address has letters is created and listed like any other', async () => {
  const record = { address: 't1b', created_ms: 1798000000000, labels: { murcott_dispatch: 's1' }, cwd: '/w', argv: ['/bin/sh'] }
  const backend = open({ core: { async call(method) {
    if (method === 'terminal.run') return record
    if (method === 'terminal.list') return { terminals: [record, { ...record, address: 'box/t7' }] }
    throw Error(method)
  } } })
  const handle = await backend.create({ argv: ['/bin/sh'], cwd: '/w', env: {}, label: 's1', name: 'n' })
  assert.deepEqual(handle, { address: 't1b', created: 1798000000000, label: 's1' })
  assert.deepEqual(await backend.list(), [handle])
})
