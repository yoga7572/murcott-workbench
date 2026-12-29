import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'

const names = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Notification',
  'PermissionRequest', 'SubagentStart', 'SubagentStop', 'SessionEnd',
  'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'Interrupt']
// How long a permission request waits for the person, in seconds. The hook leaves a little earlier by
// itself, with nothing said, and the CLI's own question in the terminal is what remains.
export const ASK_SECONDS = 3600, ASK_LEAVES_MS = (ASK_SECONDS - 20) * 1000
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
const envelope = (onStart = '') => `
const fs = require('node:fs'), path = require('node:path')
const { MURCOTT_SEAT:seat, MURCOTT_HOOK_SPOOL:dir } = process.env
if (!seat || !dir || !path.isAbsolute(dir)) process.exit(0)
const at = Date.now()
const stamp = String(at).padStart(16, '0') + '-' + String(process.hrtime.bigint()).padStart(24, '0')
const base = path.join(dir, stamp + '-' + require('node:crypto').randomUUID())
${onStart}const raw = fs.readFileSync(0)
function report(ask) {
  const head = Buffer.from('{"seat":' + JSON.stringify(seat) + ',"at":' + at + (ask ? ',"ask":"' + ask + '"' : '') + ',"event":')
  fs.writeFileSync(base + '.tmp', Buffer.concat([head, raw, Buffer.from('}\\n')]), { flag:'wx', mode:0o600 })
  fs.renameSync(base + '.tmp', base + '.json')
}
`
const writer = envelope() + 'report()\n'
// A permission request. It reports like the others and then waits until the person has answered on the
// card: what the answer file holds is printed for the CLI, byte for byte. Printing nothing leaves the
// CLI to its own question, and that is what happens when nobody is there to answer: no host, another
// host than the one it reported to, the CLI gone, the hour over. It never decides anything itself.
// A plan is not waited for: the person's own plan review tools answer the same event, and the CLI
// waits for every hook before it takes any answer (seen with the real CLI, 2026-12-24).
const asker = envelope(`
if (/^[a-zA-Z0-9_-]+$/.test(seat)) process.on('exit', () => {
  try { fs.unlinkSync(path.join(dir, '.asking-' + seat + '.' + process.pid)) } catch {}
})
`) + `
function host() {
  try {
    const text = fs.readFileSync(path.join(dir, 'host.pid'), 'utf8')
    process.kill(Number(text.split(' ')[0]), 0)
    return text
  } catch { return null }
}
let tool
try { tool = JSON.parse(raw).tool_name } catch {}
const mine = host(), parent = process.ppid
if (mine === null || typeof tool !== 'string' || !tool || tool === 'ExitPlanMode') { report(); process.exit(0) }
const id = require('node:crypto').randomUUID(), file = path.join(dir, 'answers', id + '.json')
report(id)
let looks = 0
setInterval(() => {
  let text
  try { text = fs.readFileSync(file) } catch {
    if (++looks % 10 === 0 && (host() !== mine || process.ppid !== parent || Date.now() - at > ${ASK_LEAVES_MS})) process.exit(0)
    return
  }
  try { fs.unlinkSync(file) } catch {}
  for (let i = 0; i < text.length;) i += fs.writeSync(1, text, i)
  process.exit(0)
}, 100)
`
export function writeHookSettings({ dir, spool, seat = '' }) {
  dir = resolve(dir); spool = resolve(spool)
  privateDir(dir); privateDir(spool)
  const scriptPath = join(dir, 'seat-hook.sh'), askPath = join(dir, 'seat-ask.sh'), settingsPath = join(dir, 'seat-hooks.json')
  replace(scriptPath, '#!/bin/sh\nexec >/dev/null 2>&1\numask 077\n' +
    quote(process.execPath) + ' -e ' + quote(writer) + '\nexit 0\n', 0o700)
  // Node (or the bundled Electron) may take longer to start than paste-to-Enter.
  // Leave a private, empty marker before exec. No tool arguments or event contents.
  replace(askPath, '#!/bin/sh\nexec 2>/dev/null\numask 077\n' +
    'case "$MURCOTT_SEAT" in ""|*[!a-zA-Z0-9_-]*) ;; *)\n' +
    '  if [ "$MURCOTT_HOOK_SPOOL" = ' + quote(spool) + ' ]; then\n' +
    '    set -C\n    printf "" > "$MURCOTT_HOOK_SPOOL/.asking-$MURCOTT_SEAT.$$" || true\n  fi\nesac\nexec ' +
    quote(process.execPath) + ' -e ' + quote(asker) + '\n', 0o700)
  const hooks = Object.fromEntries(names.map(name => [name, [{ hooks: [name === 'PermissionRequest'
    ? { type:'command', command:quote(askPath), timeout:ASK_SECONDS } : { type:'command', command:quote(scriptPath) }] }]]))
  replace(settingsPath, JSON.stringify({ hooks }, null, 2) + '\n', 0o600)
  return { settingsPath, scriptPath, askPath, env:{ MURCOTT_HOOK_SPOOL:spool, MURCOTT_SEAT:seat } }
}

// A hook killed before publishing its JSON cannot keep the seat waiting forever.
// Never infer a permission *answer* from a marker or a dead process.
export function asking(spool, seat) {
  if (!spool) return false
  const prefix = '.asking-' + seat + '.'
  return readdirSync(spool).some(name => {
    if (!name.startsWith(prefix)) return false
    const suffix = name.slice(prefix.length)
    if (!/^[1-9]\d{0,9}$/.test(suffix) || Number(suffix) > 2147483647) return false
    try { process.kill(Number(suffix), 0); return true }
    catch (err) { return err.code !== 'ESRCH' }
  })
}

// The host is here: permission requests may wait for it. Answers a former host left behind are for
// requests that have stopped waiting. Returns how to say that it has gone.
export function attend(spool) {
  const file = join(resolve(spool), 'host.pid'), text = process.pid + ' ' + randomUUID()
  privateDir(resolve(spool)); rmSync(join(resolve(spool), 'answers'), { recursive:true, force:true })
  privateDir(join(resolve(spool), 'answers'))
  replace(file, text, 0o600)
  return () => {
    try { if (readFileSync(file, 'utf8') === text) rmSync(file) } catch { /* already gone */ }
  }
}
// `text` is printed by the waiting hook as it is; an empty one hands the question back to the terminal.
export function writeAnswer(spool, ask, text) {
  if (!/^[0-9a-f-]{36}$/.test(ask)) throw Error('invalid ask')
  privateDir(join(spool, 'answers'))
  replace(join(spool, 'answers', ask + '.json'), text, 0o600)
}

// One host consumes a spool. If given, consume() must commit synchronously:
// failure leaves the file pending; success may replay after a crash before rename.
export function readSpool(spool, consume, onlySeat) {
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
          !row.event || typeof row.event.hook_event_name !== 'string' ||
          (row.ask !== undefined && (typeof row.ask !== 'string' || !/^[0-9a-f-]{36}$/.test(row.ask)))) throw Error('invalid envelope')
    } catch {
      if (onlySeat !== undefined) continue // leave diagnostics to the regular poll
      privateDir(join(spool, 'bad'))
      renameSync(path, join(spool, 'bad', name))
      warnings.push({ file:name, reason:'invalid_hook' }); continue
    }
    if (onlySeat !== undefined && row.seat !== onlySeat) continue
    if (consume) consume(row, name)
    privateDir(join(spool, 'done'))
    renameSync(path, join(spool, 'done', name))
    events.push(row)
  }
  return { events, warnings }
}
