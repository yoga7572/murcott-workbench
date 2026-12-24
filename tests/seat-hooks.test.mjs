import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { readSpool, writeHookSettings } from '../core/seat/hooks.mjs'

const samples = readFileSync(new URL('./seat-fixtures/hook-samples.jsonl', import.meta.url), 'utf8').trimEnd().split('\n')
function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'seat-'))
  t.after(() => rmSync(root, { recursive:true, force:true }))
  const dir = join(root, "seat's settings"), spool = join(root, 'in')
  return { root, dir, spool, ...writeHookSettings({ dir, spool, seat:'席"一\n行' }) }
}
function run(script, env, input) {
  const r = spawnSync('/bin/sh', [script], { env, input, encoding:'utf8' })
  assert.ifError(r.error); assert.equal(r.status, 0); assert.equal(r.stdout, ''); assert.equal(r.stderr, '')
}
test('private settings contain only thirteen command hooks; actual sh preserves every sample byte', t => {
  const { dir, spool, settingsPath, scriptPath, env } = fixture(t)
  const mode = path => statSync(path).mode & 0o777
  assert.deepEqual([dir, spool, settingsPath, scriptPath].map(mode), [0o700, 0o700, 0o600, 0o700])
  const settings = JSON.parse(readFileSync(settingsPath))
  assert.deepEqual(Object.keys(settings), ['hooks'])
  const names = ['SessionStart','UserPromptSubmit','Stop','StopFailure','Notification','PermissionRequest','SubagentStart','SubagentStop','SessionEnd','PreToolUse','PostToolUse','PostToolUseFailure','Interrupt']
  assert.deepEqual(Object.keys(settings.hooks).sort(), names.sort())
  const command = settings.hooks.Stop[0].hooks[0].command
  // The one that waits for the person has its own tests (seat-ask-hook).
  for (const [name, entry] of Object.entries(settings.hooks)) if (name !== 'PermissionRequest') assert.deepEqual(entry, [{ hooks:[{ type:'command', command }] }])
  for (const line of samples) {
    const raw = ' \n' + line + '\n'
    const r = spawnSync('/bin/sh', ['-c', command], { env, input:raw, encoding:'utf8' })
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', ''])
    const name = readdirSync(spool).sort().at(-1)
    assert.equal(mode(join(spool, name)), 0o600)
    assert.ok(readFileSync(join(spool, name), 'utf8').endsWith('"event":' + raw + '}\n'))
  }
  const { events, warnings } = readSpool(spool)
  assert.deepEqual(warnings, [])
  assert.deepEqual(events.map(e => e.event), samples.map(s => JSON.parse(s)))
  assert.ok(events.every(e => e.seat === env.MURCOTT_SEAT && Number.isSafeInteger(e.at)))
  assert.deepEqual(readSpool(spool), { events:[], warnings:[] })
})
test('actual sh is silent and successful with missing directory, unwritable target or missing environment', t => {
  const { root, spool, scriptPath, env } = fixture(t)
  const file = join(root, 'not-a-directory'); writeFileSync(file, '')
  for (const bad of [{ ...env, MURCOTT_HOOK_SPOOL:join(root, 'absent') }, { ...env, MURCOTT_HOOK_SPOOL:file },
    {}, { MURCOTT_HOOK_SPOOL:spool }, { MURCOTT_SEAT:'a' }]) run(scriptPath, bad, samples[0])
  const locked = join(root, 'read-only')
  mkdirSync(locked, { mode:0o500 })
  try {
    if (process.getuid() !== 0) {
      run(scriptPath, { ...env, MURCOTT_HOOK_SPOOL:locked }, samples[0])
      assert.deepEqual(readdirSync(locked), [])
    }
  } finally { chmodSync(locked, 0o700) }
  assert.deepEqual(readdirSync(spool), [])
})
test('skip partial files, quarantine malformed JSON, replay uncommitted receipt in order', t => {
  const { spool } = fixture(t)
  for (const [file, raw] of [['01.tmp', '{'], ['02.json','not json'], ['04.json',samples[1]], ['03.json',samples[0]]]) {
    writeFileSync(join(spool, file), file === '03.json' || file === '04.json' ? '{"seat":"s","at":1,"event":' + raw + '}' : raw)
  }
  const warnings = readSpool(spool, (row, name) => {
    assert.equal(row.seat, 's'); assert.match(name, /^0[34]/)
  }).warnings
  assert.deepEqual(warnings, [{ file:'02.json', reason:'invalid_hook' }])
  assert.deepEqual(readdirSync(join(spool, 'bad')), ['02.json'])
  assert.deepEqual(readdirSync(join(spool, 'done')).sort(), ['03.json','04.json'])
  writeFileSync(join(spool, '05.json'), readFileSync(join(spool, 'done', '03.json')))
  assert.throws(() => readSpool(spool, () => { throw Error('db busy') }), /db busy/)
  assert.equal(readSpool(spool).events.length, 1)
  assert.equal(readFileSync(join(spool, '01.tmp'), 'utf8'), '{')
})
