// usage: node wash.mjs [RAW] [OUT]   Turns the raw recording into the tape that may be committed.
// Removes pairing data, this machine's name and identifiers, other processes' listening ports and real paths,
// then checks the result and exits non-zero if anything identifying is left.
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { userInfo } from 'node:os'
import { join, resolve } from 'node:path'

const clone = resolve(import.meta.dirname, '../../../..')
const run = join(clone, 'tape-run')
const raw = process.argv[2] ?? join(run, 'raw.jsonl')
const out = process.argv[3] ?? join(clone, 'core/rpc/tape/base.jsonl')
const rows = readFileSync(raw, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))

// Pairing and credential fields are dropped outright; machine identifiers get a fixed stand-in.
const DROP = new Set(['deviceToken', 'pairedDeviceId', 'pairingUrl', 'pairingCode', 'publicKeyB64'])
const STAND_IN = { machineName: 'Demo Mac', peerFingerprint: 'demo-fingerprint', machineBinding: 'demo-binding' }

const user = userInfo().username
const names = ['ComputerName', 'LocalHostName', 'HostName'].flatMap((key) => {
  try {
    return [execFileSync('/usr/sbin/scutil', ['--get', key], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()]
  } catch {
    return []
  }
})
const replacements = [
  [join(run, 'demo'), '/Users/demo/projects'],
  [join(run, 'home'), '/Users/demo'],
  [join(run, 'ud'), '/Users/demo/.murcott-data'],
  [clone, '/Users/demo/murcott'],
  [`/Users/${user}`, '/Users/demo'],
  ...names.map((name) => [name, 'demo-mac']),
  [user, 'demo']
].filter(([from]) => from)
const scrub = (text) => replacements.reduce((t, [from, to]) => t.split(from).join(to), text)

function clean(value) {
  if (typeof value === 'string') return scrub(value)
  if (Array.isArray(value)) return value.map(clean)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !DROP.has(key))
      .map(([key, v]) => [scrub(key), key in STAND_IN && typeof v === 'string' && v ? STAND_IN[key] : clean(v)])
  )
}

const washed = rows.map((row) => {
  if (row.k === 'sub-binary') {
    // Terminal frames carry no payload length, so replacing bytes inside one is safe.
    const bytes = Buffer.from(row.b64, 'base64')
    const header = bytes.subarray(0, 16)
    let body = bytes.subarray(16)
    for (const [from, to] of replacements) {
      const needle = Buffer.from(from)
      for (let i = body.indexOf(needle); i !== -1; i = body.indexOf(needle)) {
        body = Buffer.concat([body.subarray(0, i), Buffer.from(to), body.subarray(i + needle.length)])
      }
    }
    return { ...row, b64: Buffer.concat([header, body]).toString('base64') }
  }
  // The port scan lists every listener on the recording machine; keep only the demo workspaces' own.
  const result = row.method === 'workspacePorts.scan' ? row.response?.result : null
  if (result?.ports) result.ports = result.ports.filter((port) => port.kind === 'workspace')
  return clean(row)
})

const text = washed.map((row) => JSON.stringify(row)).join('\n') + '\n'
writeFileSync(out, text)

const binary = Buffer.concat(washed.filter((r) => r.k === 'sub-binary').map((r) => Buffer.from(r.b64, 'base64')))
const count = (needle) =>
  text.toLowerCase().split(needle.toLowerCase()).length -
  1 +
  (binary.toString('utf8').toLowerCase().split(needle.toLowerCase()).length - 1)
const identifying = [user, ...names, 'murcott://pair', 'deviceToken', 'pairedDeviceId', 'lanes/2026']
const left = identifying.map((needle) => count(needle))
console.log(`rows ${washed.length}; identifying strings left (${identifying.length} checked): ${left.reduce((a, b) => a + b, 0)}`)
for (const word of ['token', 'pair']) {
  const hits = {}
  for (const match of text.matchAll(new RegExp(`[A-Za-z0-9_]*${word}[A-Za-z0-9_]*`, 'gi'))) {
    hits[match[0]] = (hits[match[0]] ?? 0) + 1
  }
  console.log(`grep -i ${word}:`, count(word), JSON.stringify(hits))
}
process.exit(left.some(Boolean) ? 1 : 0)
