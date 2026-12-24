import '../../../../shared/remote-runtime/host-store/environment-store-worker-test-fixture'
import { PassThrough } from 'node:stream'
import { ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPairingRedactor, redactingSpawn } from './serve-pairing-redaction'

const READY = [
  'Murcott server ready',
  'Bound endpoint: ws://0.0.0.0:6768',
  'Web client URL: https://host/web#pairing=secret',
  'Mobile pairing QR:',
  '█▀▀▀▀▀█ secret-qr',
  '█ ███ █',
  'Pairing URL: murcott://pair?code=secret',
  '[serve] later log line'
]

describe('supervised pairing redaction', () => {
  afterEach(() => vi.restoreAllMocks())

  it('drops every line that carries the offer and keeps the rest', () => {
    const redact = createPairingRedactor()
    const kept = READY.map(redact).filter((line) => line !== null)
    expect(kept.join('\n')).not.toContain('secret')
    expect(kept.join('\n')).not.toContain('█')
  })

  it('blanks the pairing offer in the JSON readiness line', () => {
    const line = JSON.stringify({
      type: 'murcott_server_ready',
      endpoint: 'ws://x',
      pairing: { available: true, url: 'murcott://pair?code=secret' }
    })
    const kept = createPairingRedactor()(line)
    expect(kept).not.toContain('secret')
    expect(JSON.parse(kept ?? '{}')).toMatchObject({
      endpoint: 'ws://x',
      pairing: { available: false }
    })
  })

  it('pipes only stdout through the redactor and keeps the ipc slot', async () => {
    const stdout = new PassThrough()
    const child = new ChildProcess()
    child.stdout = stdout
    const spawn = vi.fn((): ChildProcess => child)
    const written: string[] = []
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      written.push(String(chunk))
      return true
    })
    redactingSpawn(spawn)({
      program: 'murcott-shell',
      stdio: ['inherit', 'inherit', 'inherit', 'ipc']
    })
    expect(spawn).toHaveBeenCalledWith({
      program: 'murcott-shell',
      stdio: ['inherit', 'pipe', 'inherit', 'ipc']
    })
    const drained = once(stdout, 'end')
    stdout.end(`${READY.join('\n')}\n`)
    await drained
    expect(written.join('')).toContain('later log line')
    expect(written.join('')).not.toContain('secret')
  })
})
