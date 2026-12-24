// The backend counts history in lines. Asked with a yes or no it gives none, and a window that
// comes back, or a tab shown again, then holds only the last screen (seen in the real window).
import assert from 'node:assert/strict'
import test from 'node:test'
import { Op, decodeFrame, jsonFrame } from '../core/pane/frames.mjs'
import { createPaneStreams } from '../core/pane/streams.mjs'
import { backend } from './pane-fixtures/backend.mjs'

test('every attach, the first and the one after a snapshot request, asks for lines of history', async () => {
  const terminals = backend()
  const { handle } = await terminals.create({ cwd: '/' }), frames = []
  const streams = createPaneStreams({ terminals, resolve: () => ({ handle, cwd: '/', ptyId: 'p', incarnationId: 'i' }),
    send: { text() {}, binary: bytes => frames.push(decodeFrame(bytes)) } })
  await streams.receive(jsonFrame(Op.Subscribe, 0, { terminal: handle, streamId: 1, capabilities: {} }))
  await streams.receive(jsonFrame(Op.SnapshotRequest, 1, { requestId: 1, scrollbackRows: 100 }))
  assert.equal(terminals.attached.length, 2)
  for (const { options } of terminals.attached) {
    assert.equal(typeof options.history, 'number')
    assert.ok(options.history >= 1000, `asked for ${options.history} lines`)
  }
  // The page keeps one terminal across tab switches; the backend repaints as if for a new one.
  // Each attach therefore hands the page an image that makes its terminal new, inside the snapshot
  // so that it takes no place in the output count. Without it the history is added once per return.
  const images = frames.filter(f => f.opcode === Op.SnapshotChunk).map(f => f.payload.toString())
  assert.deepEqual(images, ['\x1bc', '\x1bc'])
  assert.deepEqual(frames.filter(f => f.opcode === Op.Output), [])
})
