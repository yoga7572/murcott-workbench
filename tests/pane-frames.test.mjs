import test from 'node:test'
import assert from 'node:assert/strict'
import tape from './pane-fixtures/binary.json' with { type: 'json' }
import { Op, decodeFrame, encodeFrame, jsonFrame, readObject } from '../core/pane/frames.mjs'

test('all 15 recorded binary messages round-trip byte for byte, including sliced views', () => {
  assert.equal(tape.length, 15)
  for (const [line, b64] of tape) {
    const b = Buffer.from(b64, 'base64')
    const frame = decodeFrame(Buffer.concat([Buffer.from([17]), b]).subarray(1))
    assert.deepEqual(encodeFrame(frame), b, 'L' + line)
  }
})

test('both wire directions round-trip, high/low sequence words and flags included', () => {
  for (const opcode of Object.values(Op)) {
    const frame = { opcode, streamId: 1000, seq: 2 ** 40 + 17, flags: 1, payload: Buffer.from('中') }
    assert.deepEqual(decodeFrame(encodeFrame(frame)), frame)
  }
  assert.deepEqual(readObject(decodeFrame(jsonFrame(Op.Resized, 9, { cols: 42 })).payload), { cols: 42 })
})

test('short, wrong magic/version, unknown opcode and unrepresentable sequence are explicit errors', () => {
  const b = encodeFrame({ opcode: Op.Input, streamId: 3 })
  for (const [i, v, error] of [[0, 3, 'bad_magic'], [1, 2, 'bad_version'], [2, 255, 'unknown_opcode'], [11, 255, 'unsafe_seq']]) {
    const corrupt = Buffer.from(b)
    corrupt[i] = v
    assert.deepEqual(decodeFrame(corrupt), { error, streamId: 3 })
  }
  assert.equal(decodeFrame(b.subarray(3)).error, 'short_header')
  assert.equal(decodeFrame(null).error, 'not_bytes')
  assert.equal(readObject(Buffer.from('{')), null)
})
