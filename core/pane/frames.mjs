// A packet is exactly one WebSocket message; no length prefix or padding.
export const Op = Object.freeze(Object.fromEntries(
  'Output SnapshotStart SnapshotChunk SnapshotEnd Resized Error Input Resize Subscribe Unsubscribe SnapshotRequest Metadata Ack ClaimViewport OutputSpan SetOutputPaused WriteUnavailable InputAck PausedOutputDropped SetOutputCadence'
    .split(' ').map((name, i) => [name, i + 1])))
const known = new Set(Object.values(Op))
const word = 0x100000000
export const uint = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max

export function encodeFrame({ opcode, streamId, seq = 0, flags = 0, payload = Buffer.alloc(0) }) {
  if (!known.has(opcode) || !uint(streamId, word - 1) || !uint(flags, 255) ||
      !uint(seq, Number.MAX_SAFE_INTEGER) || !(payload instanceof Uint8Array)) {
    throw new RangeError('Invalid frame fields')
  }
  const out = Buffer.allocUnsafe(16 + payload.length)
  out.set([0x74, 1, opcode, flags])
  out.writeUInt32LE(streamId, 4)
  out.writeUInt32LE(Math.floor(seq / word), 8)
  out.writeUInt32LE(seq % word, 12)
  out.set(payload, 16)
  return out
}

export function decodeFrame(bytes) {
  if (!(bytes instanceof Uint8Array)) return { error: 'not_bytes' }
  const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const streamId = b.length >= 8 ? b.readUInt32LE(4) : undefined
  if (b.length < 16) return { error: 'short_header', streamId }
  if (b[0] !== 0x74) return { error: 'bad_magic', streamId }
  if (b[1] !== 1) return { error: 'bad_version', streamId }
  if (!known.has(b[2])) return { error: 'unknown_opcode', streamId }
  const seq = b.readUInt32LE(8) * word + b.readUInt32LE(12)
  if (!Number.isSafeInteger(seq)) return { error: 'unsafe_seq', streamId }
  return { opcode: b[2], flags: b[3], streamId, seq, payload: b.subarray(16) }
}

export function jsonFrame(opcode, streamId, value, seq = 0) {
  return encodeFrame({ opcode, streamId, seq, payload: Buffer.from(JSON.stringify(value)) })
}

export function readObject(payload) {
  if (payload.length > 8 * 1024 * 1024) return null
  try {
    const value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch { return null }
}
