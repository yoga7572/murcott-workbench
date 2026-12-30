import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, rmSync, copyFileSync, cpSync, symlinkSync, chmodSync, statSync } from 'node:fs'
import { spawnSync, spawn } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'
const source = path.resolve(import.meta.dirname, '..')
const baseFiles = [
  'desktop/out/window/local-index.html', 'core/value.mjs',
  ...'main desk home packed install trouble backend as-node bundle words first-run onboarding'.split(' ').map(name => 'shell/window/' + name + '.mjs'),
  'shell/window/preload.cjs', 'mods/workbench/product.mjs', 'mods/workbench/locale.mjs', 'plugins/wasm-host.mjs',
  'plugins/manual/plugin.json', 'sources/common.mjs', 'web/icon-512.png', 'themes/light/theme.json'
]
const RG = 'desktop/node_modules/@vscode/ripgrep-universal/bin/darwin-arm64/rg'
const ELECTRON_PACKAGE = 'desktop/node_modules/electron/package.json'
const ELECTRON_PLIST = 'Contents/Frameworks/Electron Framework.framework/Resources/Info.plist'
const plist = version => '<plist><dict><key>CFBundleVersion</key><string>' + version + '</string></dict></plist>'
const ids = ['AC-1.1', 'AC-1.2', 'AC-1.3', 'AC-1.4', 'AC-1.5']
const names = ['tests/one.test.mjs', 'tests/two.test.mjs', 'tests/one.test.mjs', '—', 'desk.spec.tsx']
const hostTest = (name, body) => "import test from 'node:test'; import assert from 'node:assert/strict'; test(" + JSON.stringify(name) + ', ' + body + ');'
function fixture(t, options = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'evid-')), repo = path.join(dir, 'repo'), pages = path.join(dir, 'pages'), evidence = path.join(dir, 'evidence')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const put = (file, content = 'x') => { const target = path.resolve(repo, file); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, content); return target }
  const env = { ...process.env, MURCOTT_CORE: path.join(dir, 'core-program'), MURCOTT_TERM: path.join(dir, 'term-program') }
  if (!options.nested) delete env.NODE_TEST_CONTEXT
  const run = (bin, args, extra = {}) => spawnSync(bin, args, { cwd: repo, encoding: 'utf8', env, ...extra })
  const git = (...args) => { const result = run('git', args); assert.equal(result.status, 0, result.stderr); return result.stdout.trim() }
  mkdirSync(repo); mkdirSync(pages)
  for (const file of baseFiles) put(file)
  put('core/value.mjs', 'export default true')
  chmodSync(put(RG, 'search tool'), 0o755)
  put(ELECTRON_PACKAGE, JSON.stringify({ version: '45.6.1' }))
  put('desktop/src/main/unused.js')
  put('README.md')
  put('.gitignore', 'desktop/out/\ndesktop/node_modules/\n')
  put('shell/window/env.sh', ':')
  put('shell/window/programs.sh', 'core="$MURCOTT_CORE"\nterm="$MURCOTT_TERM"\n')
  for (const file of [env.MURCOTT_CORE, env.MURCOTT_TERM]) { writeFileSync(file, '#!/bin/sh\nexit 0\n'); chmodSync(file, 0o755) }
  mkdirSync(path.join(repo, 'tools'))
  for (const file of ['acceptance.mjs', 'fingerprint.mjs']) {
    try { copyFileSync(path.join(source, 'tools', file), path.join(repo, 'tools', file)) } catch (error) { if (file !== 'fingerprint.mjs') throw error }
  }
  put('tests/one.test.mjs', "import value from '../core/value.mjs'; " + hostTest('one', '() => assert.equal(value, true)'))
  put('tests/two.test.mjs', hostTest('two', '() => assert.ok(true)'))
  put('desktop/src/desk.spec.tsx')
  git('init', '-q'); git('config', 'user.name', 'Fixture'); git('config', 'user.email', 'fixture@example.invalid'); git('add', '.'); git('commit', '-qm', 'base')
  const built = () => put('desktop/out/window/built-from', git('rev-parse', 'HEAD') + ' clean\n')
  built()
  const spec = (tests = names, omit = -1) => {
    writeFileSync(path.join(pages, '路一-demo.md'), ids.map((id, i) => '| ' + id + ' | 0.1 | 2.1 | Item ' + i + ' | Check |').join('\n') + '\n')
    writeFileSync(path.join(pages, '規格表.md'), [...ids, 'AC-1.9'].map((id, i) => i === omit ? '' :
      '| ' + id + ' | Item | 0.1 | 2.1 | — | — | ' + git('rev-parse', '--short=9', 'HEAD') + ' | ' + (tests[i] ?? '—') + ' | sample | ' + (i === 5 ? '作廢' : '過') + ' |').join('\n'))
  }
  spec()
  const cli = (verb, ...args) => run(process.execPath, ['tools/acceptance.mjs', verb, pages, evidence, ...args])
  const ok = (verb, ...args) => { const r = cli(verb, ...args); assert.equal(r.status, 0, r.stderr); return r.stdout }
  const print = (...args) => { const r = run(process.execPath, ['tools/fingerprint.mjs', ...args]); assert.equal(r.status, 0, r.stderr); return JSON.parse(r.stdout) }
  const states = () => Object.fromEntries(ok('table').split('\n').filter(line => line.startsWith('| AC-')).map(line => { const [, id,, state] = line.split('|').map(x => x.trim()); return [id, state] }))
  const rows = () => readdirSync(evidence).filter(name => name.endsWith('.jsonl')).sort((a,b) => Number(statSync(path.join(evidence,a),{bigint:true}).mtimeNs - statSync(path.join(evidence,b),{bigint:true}).mtimeNs)).flatMap(name => readFileSync(path.join(evidence, name), 'utf8').split('\n').filter(Boolean).map(JSON.parse))
  const take = (records, file = 'walk.json') => { const target = path.join(dir, file); writeFileSync(target, JSON.stringify(records)); return cli('take', target) }
  const row = (id, result, print) => ({ ac: [id], item: 'check', result, saw: 'sample', commit: git('rev-parse', 'HEAD'), judge: '程式', print })
  return { dir, repo, pages, evidence, env, put, run, git, spec, built, cli, ok, print, states, rows, take, row }
}
test('table counts requirement rows, not obsolete rows in the table', t => {
  const f = fixture(t); f.ok('seed')
  const output = f.ok('table')
  assert.equal(Object.keys(f.states()).length, 5); assert.match(output, /0\.1 共 5 條/)
})
test('broken and restored code selects earlier matching evidence', t => {
  const f = fixture(t); const table = path.join(f.pages, '規格表.md')
  writeFileSync(table, readFileSync(table, 'utf8').replaceAll(f.git('rev-parse', '--short=9', 'HEAD'), 'aaaaaaaaa'))
  f.ok('seed'); f.ok('test', ...ids.slice(0, 3))
  f.put('core/value.mjs', 'export default false'); f.ok('test', ...ids.slice(0, 3))
  assert.equal(f.states()[ids[0]], '不過'); assert.equal(f.states()[ids[1]], '待重走，測試仍過')
  f.put('core/value.mjs', 'export default true'); assert.equal(f.states()[ids[0]], '待重走，測試仍過')
})
test('unpacked source deletion preserves current walk and test status', t => {
  const f = fixture(t); f.ok('seed')
  // The original trial uses commits, so this red test does not need fingerprint.mjs.
  const p = (() => { const r = f.run(process.execPath, ['tools/fingerprint.mjs']); return r.status === 0 ? JSON.parse(r.stdout) : null })()
  assert.equal(f.take([f.row(ids[3], '過', p)]).status, 0)
  f.ok('test', ids[0]); const states = f.states()
  rmSync(path.join(f.repo, 'desktop/src/main/unused.js')); f.git('add', '-A'); f.git('commit', '-qm', 'remove unused')
  assert.deepEqual(f.states(), states)
})
test('each product component invalidates previous walk; metadata does not', t => {
  const f = fixture(t); f.ok('seed'); f.ok('test', ids[0]); assert.equal(f.take([f.row(ids[3], '過', f.print())]).status, 0)
  const before = f.states()
  for (const name of ['desktop/out/window/local-index.html', 'core/value.mjs', 'shell/window/main.mjs', 'themes/light/theme.json', f.env.MURCOTT_CORE, f.env.MURCOTT_TERM]) {
    const file = path.resolve(f.repo, name), original = readFileSync(file)
    writeFileSync(file, 'changed')
    assert.equal(f.states()[ids[0]], '待重驗', name); assert.equal(f.states()[ids[3]], '待重驗', name)
    writeFileSync(file, original); assert.deepEqual(f.states(), before)
  }
  f.put('README.md', 'changed'); f.put('desktop/out/window/built-from', 'different'); assert.deepEqual(f.states(), before)
})
test('repository and app fingerprints agree; package metadata not hashed', t => {
  const f = fixture(t), app = path.join(f.dir, 'Test.app'), root = path.join(app, 'Contents/Resources/app'), bin = path.join(app, 'Contents/Resources/bin')
  for (const name of baseFiles) { const target = path.join(root, name); mkdirSync(path.dirname(target), { recursive: true }); copyFileSync(path.join(f.repo, name), target) }
  mkdirSync(bin, { recursive: true }); copyFileSync(f.env.MURCOTT_CORE, path.join(bin, 'herdr-core')); copyFileSync(f.env.MURCOTT_TERM, path.join(bin, 'murcott-term'))
  copyFileSync(path.join(f.repo, RG), path.join(bin, 'rg'))
  const info = path.join(app, ELECTRON_PLIST)
  mkdirSync(path.dirname(info), { recursive: true }); writeFileSync(info, plist('45.6.1'))
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({commit: 'a'}))
  assert.deepEqual(f.print(), f.print('--app', app))
  writeFileSync(path.join(root, 'package.json'), JSON.stringify({commit: 'b'})); assert.deepEqual(f.print(), f.print('--app', app))
  assert.match(f.ok('table', '--app', app), /commit b/)
})
test('pack files filter stays in agreement with fingerprint source', async () => {
  const { PACK_FILTERS } = await import('../tools/fingerprint.mjs')
  const config = readFileSync(path.join(source, 'shell/window/app/electron-builder.config.cjs'), 'utf8')
  assert.deepEqual([...config.matchAll(/\b(files|extraFiles|extraResources)['"]?\s*:/g)].map(hit => hit[1]),
    ['files', 'extraResources'], 'update the fingerprint before adding platform-specific files')
  // Read the entire literal files array without executing the build configuration.
  const block = config.match(/^  files:\s*\[([^]*?)^  \],\s*\n  extraResources:/m)?.[1]
  assert.ok(block, 'files array not found')
  const group = /\{\s*from:\s*repo,\s*to:\s*'\.',\s*filter:\s*\[((?:\s*'[^']+'\s*,?)+)\]\s*\}/g
  const filters = [...block.matchAll(group)].flatMap(match => [...match[1].matchAll(/'([^']+)'/g)].map(m => m[1]))
  assert.match(block.replace(group, 'GROUP'), /^\s*'package\.json'\s*,\s*GROUP(?:\s*,\s*GROUP)*\s*,?\s*$/,
    'unrecognised files entry')
  assert.deepEqual(filters, PACK_FILTERS)
})
test('test called by node test runner actually runs', t => {
  const f = fixture(t, { nested: true }); f.ok('seed'); f.ok('test', ids[0]); assert.equal(f.rows().find(row => row.judge === '測試').result, '過')
})
test('all skipped is unverified, partial skip is reported', t => {
  const f = fixture(t)
  f.put('tests/one.test.mjs', "import test from 'node:test'; test.skip('no', () => {});")
  f.ok('test', ids[0]); let row = f.rows().at(-1); assert.equal(row.result, '沒驗到'); assert.match(row.saw, /Skipped 1/)
  f.put('tests/one.test.mjs', "import test from 'node:test'; test.skip('no', () => {}); test('yes', () => {});")
  f.ok('test', ids[0]); row = f.rows().at(-1); assert.equal(row.result, '過'); assert.match(row.saw, /Skipped 1/)
})
test('seed is one time; missing page table entry remains visible', t => {
  const f = fixture(t); f.spec(names, 4); f.ok('seed'); assert.notEqual(f.cli('seed').status, 0)
  assert.equal(f.states()[ids[4]], '沒有證據')
})
test('take validates entire file, hashes content, and deduplicates', t => {
  const f = fixture(t), print = f.print(), good = f.row(ids[0], '過', print)
  for (const bad of [{ ...good, judge: '測試' }, { ...good, result: '未走查' }, { ...good, ac: ['AC-9.9'] }, { ...good, print: undefined }, { ...good, print: {} }]) {
    const r = f.take([good, bad]); assert.notEqual(r.status, 0); assert.match(r.stderr, /row 2/i)
  }
  assert.equal(f.take([good]).status, 0); assert.equal(f.take([good], 'copy.json').status, 0)
  assert.equal(f.rows().length, 1); assert.match(f.rows()[0].run, /^[0-9a-f]{64}$/)
})
test('ambiguous file and missing named file are unverified', t => {
  const f = fixture(t); f.put('other/one.test.mjs'); f.git('add', '.'); f.git('commit', '-qm', 'duplicate')
  f.spec(['one.test.mjs', 'missing.test.mjs']); f.ok('test', ...ids.slice(0, 2))
  const rows = f.rows(); assert.equal(rows[0].result, '沒驗到'); assert.match(rows[0].saw, /other\/one.test.mjs.*tests\/one.test.mjs/)
  assert.equal(rows[1].result, '沒驗到'); assert.match(rows[1].saw, /not found/)
})
test('fingerprint fails on missing part; test rejects app option', t => {
  const f = fixture(t); rmSync(path.join(f.repo, 'desktop/out/window/local-index.html'))
  const r = f.run(process.execPath, ['tools/fingerprint.mjs']); assert.notEqual(r.status, 0); assert.match(r.stderr, /build the page/)
  assert.notEqual(f.cli('test', '--app', 'no').status, 0)
})
test('changed product during test writes no evidence', t => {
  const f = fixture(t)
  f.put('tests/one.test.mjs', "import test from 'node:test'; import { appendFileSync } from 'node:fs'; test('change', () => appendFileSync('core/value.mjs', '\\n// change'));")
  const r = f.cli('test', ids[0]); assert.notEqual(r.status, 0); assert.match(r.stderr, /changed during testing/)
})
test('desktop tests require matching clean source; host tests still run', t => {
  const f = fixture(t)
  const executable = f.put('desktop/node_modules/.bin/vitest', '#!/usr/bin/env node\nconst fs = require("node:fs"); fs.writeFileSync(process.argv.find(a=>a.startsWith("--outputFile=")).slice(13), JSON.stringify({success:true,testResults:[{name:process.cwd()+"/src/desk.spec.tsx", status:"passed", assertionResults:[{status:"passed",title:"check"}]}]}));\n')
  chmodSync(executable, 0o755); f.built(); f.ok('test', ids[4]); assert.equal(f.rows().at(-1).result, '過')
  f.put('desktop/src/main/unused.js', 'change'); f.ok('test', ids[0], ids[4])
  const rows = f.rows().filter(row => row.judge === '測試'); assert.ok(rows.some(row => row.ac[0] === ids[0] && row.result === '過')); assert.ok(rows.some(row => row.ac[0] === ids[4] && row.result === '沒驗到' && /Rebuild/.test(row.saw)))
})
test('partial last log does not erase complete evidence', t => {
  const f = fixture(t); f.ok('seed')
  assert.equal(f.take([f.row(ids[3], '過', f.print())]).status, 0)
  writeFileSync(path.join(f.evidence, 'broken.jsonl'), '{"ac":')
  assert.equal(f.states()[ids[3]], '過')
})
test('XML-special names and unicode filename count correctly', t => {
  const f = fixture(t); f.put('tests/空 白.test.mjs', hostTest('failure < "&', '() => {}'))
  f.git('add', '.'); f.git('commit', '-qm', 'unicode')
  f.spec(['tests/空 白.test.mjs']); f.ok('test', ids[0]); assert.equal(f.rows().at(-1).result, '過')
})
test('crash after all items pass cannot certify a file', t => {
  const f = fixture(t); f.put('tests/one.test.mjs', hostTest('yes', '() => {}') + '\nsetTimeout(() => process.exit(3), 30);')
  f.ok('test', ids[0]); assert.equal(f.rows().at(-1).result, '沒驗到')
})
test('two simultaneous test writers preserve both completed batches', async t => {
  const f = fixture(t)
  const execute = id => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['tools/acceptance.mjs', 'test', f.pages, f.evidence, id], { cwd:f.repo, env:f.env, stdio:'ignore' })
    child.once('error', reject); child.once('exit', resolve)
  })
  assert.deepEqual(await Promise.all([execute(ids[0]), execute(ids[1])]), [0,0])
  assert.deepEqual(f.rows().map(row=>row.ac[0]).sort(), ids.slice(0,2)); assert.ok(f.rows().every(row=>row.result === '過'))
})
test('linked temporary directory yields correct test evidence', t => {
  const f = fixture(t), link = path.join(f.dir, 'linked')
  symlinkSync(f.repo, link, 'dir')
  const r = f.run(process.execPath, ['tools/acceptance.mjs', 'test', f.pages, f.evidence, ids[0]], { cwd:link })
  assert.equal(r.status,0,r.stderr); assert.equal(f.rows().at(-1).result,'過')
})
test('a failed row from the same walk decides; failed stale walk stays stale', t => {
  const f = fixture(t), p = f.print()
  assert.equal(f.take([f.row(ids[0], '不過', p), f.row(ids[0], '過', p)]).status,0)
  assert.equal(f.states()[ids[0]],'不過')
  f.put('core/value.mjs','changed'); assert.equal(f.states()[ids[0]],'不過（舊）')
})

test('seed written later remains older and imported order fields are ignored', t => {
  const f = fixture(t), p = f.print()
  assert.equal(f.take([{ ...f.row(ids[0], '不過', p), sequence: 0, ordinal: 99 }]).status, 0)
  f.ok('seed')
  assert.equal(f.states()[ids[0]], '不過')
  const own = f.rows().find(row => row.judge === '程式')
  assert.equal(own.sequence, 1); assert.equal(own.ordinal, 0)
  assert.ok(f.rows().filter(row => row.run === 'seed').every(row => row.sequence === 0))
})
test('electron version is recorded but does not invalidate matching evidence', t => {
  const f = fixture(t), p = f.print()
  assert.equal(f.take([f.row(ids[0], '過', p)]).status, 0)
  f.put(ELECTRON_PACKAGE, JSON.stringify({ version: '45.6.2' }))
  assert.equal(f.print().electronVersion, '45.6.2')
  assert.equal(f.states()[ids[0]], '過')
  f.put(RG, 'different search tool')
  assert.equal(f.states()[ids[0]], '待重驗')
})
test('missing runtime version fails with an actionable diagnostic', t => {
  const f = fixture(t)
  f.put(ELECTRON_PACKAGE, '{}')
  const r = f.run(process.execPath, ['tools/fingerprint.mjs'])
  assert.notEqual(r.status, 0)
  assert.match(r.stderr, /electron\/package\.json.*install Electron/)
  assert.equal(r.stdout, '')
})
