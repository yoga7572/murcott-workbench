import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'

const names = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification',
  'PermissionRequest', 'SubagentStart', 'SubagentStop', 'SessionEnd']
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'"

function privateDir(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 })
  if (!lstatSync(path).isDirectory()) throw Error('expected a private directory')
  chmodSync(path, 0o700)
}
function replace(path, data, mode) {
  const tmp = path + '.' + randomUUID() + '.tmp'
  writeFileSync(tmp, data, { flag: 'wx', mode })
  chmodSync(tmp, mode)
  renameSync(tmp, path)
}

// Embed a tiny byte-preserving writer in the sh entry point. No jq, shell
// interpolation of event data, platform-specific date, or extra script file.
const writer = `
const fs = require('node:fs'), path = require('node:path')
const { MURCOTT_SEAT:seat, MURCOTT_HOOK_SPOOL:dir } = process.env
if (!seat || !dir || !path.isAbsolute(dir)) process.exit(0)
const at = Date.now()
const stamp = String(at).padStart(16, '0') + '-' + String(process.hrtime.bigint()).padStart(24, '0')
const base = path.join(dir, stamp + '-' + require('node:crypto').randomUUID())
const raw = fs.readFileSync(0)
const head = Buffer.from('{"seat":' + JSON.stringify(seat) + ',"at":' + at + ',"event":')
fs.writeFileSync(base + '.tmp', Buffer.concat([head, raw, Buffer.from('}\\n')]), { flag:'wx', mode:0o600 })
fs.renameSync(base + '.tmp', base + '.json')
`
export function writeHookSettings({ dir, spool, seat = '' }) {
  dir = resolve(dir); spool = resolve(spool)
  privateDir(dir); privateDir(spool)
  const scriptPath = join(dir, 'seat-hook.sh'), settingsPath = join(dir, 'seat-hooks.json')
  replace(scriptPath, '#!/bin/sh\nexec >/dev/null 2>&1\numask 077\n' +
    quote(process.execPath) + ' -e ' + quote(writer) + '\nexit 0\n', 0o700)
  const hooks = Object.fromEntries(names.map(name => [name, [{ hooks: [{ type:'command', command:quote(scriptPath) }] }]]))
  replace(settingsPath, JSON.stringify({ hooks }, null, 2) + '\n', 0o600)
  return { settingsPath, scriptPath, env:{ MURCOTT_HOOK_SPOOL:spool, MURCOTT_SEAT:seat } }
}

// One host consumes a spool. If given, consume() must commit synchronously:
// failure leaves the file pending; success may replay after a crash before rename.
export function readSpool(spool, consume) {
  const events = [], warnings = []
  for (const name of readdirSync(spool).sort()) {
    if (!name.endsWith('.json')) continue
    const path = join(spool, name)
    if (!lstatSync(path).isFile()) continue
    const raw = readFileSync(path)
    let row
    try {
      row = JSON.parse(new TextDecoder('utf8', { fatal:true }).decode(raw))
      if (!row || typeof row.seat !== 'string' || !row.seat || !Number.isSafeInteger(row.at) ||
          !row.event || typeof row.event.hook_event_name !== 'string') throw Error('invalid envelope')
    } catch {
      privateDir(join(spool, 'bad'))
      renameSync(path, join(spool, 'bad', name))
      warnings.push({ file:name, reason:'invalid_hook' }); continue
    }
    if (consume) consume(row, name)
    privateDir(join(spool, 'done'))
    renameSync(path, join(spool, 'done', name))
    events.push(row)
  }
  return { events, warnings }
}
