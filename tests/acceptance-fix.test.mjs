// Three gaps left in the evidence tool. Each test builds its own throw-away copy and fails on the code before the fix.
import test from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, chmodSync, copyFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import path from 'node:path'

const source = path.resolve(import.meta.dirname, '..')
const products = [
  'desktop/out/window/local-index.html', 'core/value.mjs',
  ...'main desk home packed install trouble backend as-node bundle words first-run onboarding'.split(' ').map(name => 'shell/window/' + name + '.mjs'),
  'shell/window/preload.cjs', 'mods/workbench/product.mjs', 'mods/workbench/locale.mjs', 'plugins/wasm-host.mjs',
  'plugins/manual/plugin.json', 'sources/common.mjs', 'web/icon-512.png', 'themes/light/theme.json'
]
const RG = 'desktop/node_modules/@vscode/ripgrep-universal/bin/darwin-arm64/rg'
const FRAMEWORK = 'Contents/Frameworks/Electron Framework.framework'
const plist = version => '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0">\n<dict>\n\t<key>CFBundleVersion</key>\n\t<string>' + version + '</string>\n</dict>\n</plist>\n'
const put = (root, file, content = 'x') => { const target = path.resolve(root, file); mkdirSync(path.dirname(target), { recursive: true }); writeFileSync(target, content); return target }
const environment = extra => { const env = { ...process.env, ...extra }; delete env.NODE_TEST_CONTEXT; return env }

function fixture(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'evidfix-')), repo = path.join(dir, 'repo'), pages = path.join(dir, 'pages'), app = path.join(dir, 'Test.app')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = environment({ MURCOTT_CORE: path.join(dir, 'core-program'), MURCOTT_TERM: path.join(dir, 'term-program') })
  const run = (bin, args) => spawnSync(bin, args, { cwd: repo, encoding: 'utf8', env })
  const ok = (bin, args) => { const r = run(bin, args); assert.equal(r.status, 0, r.stderr); return r.stdout }
  mkdirSync(repo); mkdirSync(pages)
  for (const file of products) put(repo, file)
  put(repo, '.gitignore', 'desktop/out/\ndesktop/node_modules/\n')
  put(repo, 'shell/window/env.sh', ':')
  put(repo, 'shell/window/programs.sh', 'core="$MURCOTT_CORE"\nterm="$MURCOTT_TERM"\n')
  chmodSync(put(repo, RG, 'search tool'), 0o755)
  put(repo, 'desktop/node_modules/electron/package.json', JSON.stringify({ version: '45.6.1' }))
  for (const file of [env.MURCOTT_CORE, env.MURCOTT_TERM]) { writeFileSync(file, '#!/bin/sh\nexit 0\n'); chmodSync(file, 0o755) }
  for (const file of ['acceptance.mjs', 'fingerprint.mjs']) put(repo, 'tools/' + file, readFileSync(path.join(source, 'tools', file)))
  ok('git', ['init', '-q']); ok('git', ['add', '.'])
  ok('git', ['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'base'])
  put(pages, '路一-demo.md', '| AC-1.1 | 0.1 | 2.1 | Item | Check |\n')
  put(pages, '規格表.md', '| AC-1.1 | Item | 0.1 | 2.1 | — | — | — | — | sample | 過 |\n')
  const contents = path.join(app, 'Contents/Resources')
  for (const file of products) put(path.join(contents, 'app'), file, readFileSync(path.join(repo, file)))
  for (const [from, name] of [[env.MURCOTT_CORE, 'herdr-core'], [env.MURCOTT_TERM, 'murcott-term'], [path.join(repo, RG), 'rg']]) {
    mkdirSync(path.join(contents, 'bin'), { recursive: true }); copyFileSync(from, path.join(contents, 'bin', name))
  }
  put(path.join(contents, 'bin'), 'rg.LICENSE', 'license')
  put(path.join(app, FRAMEWORK), 'Resources/Info.plist', plist('45.6.1'))
  put(path.join(app, FRAMEWORK), 'Electron Framework', 'runtime')
  const print = (...args) => ok(process.execPath, ['tools/fingerprint.mjs', ...args]).trim()
  return { dir, repo, pages, app, run, ok, print }
}

for (const [first, last] of [['過', '不過'], ['不過', '過']]) {
  test('the later result (' + last + ' after ' + first + ') still decides after a copy that drops file times', t => {
    const f = fixture(t), evidence = path.join(f.dir, 'evidence'), now = JSON.parse(f.print())
    const cli = (verb, folder, ...args) => f.ok(process.execPath, ['tools/acceptance.mjs', verb, f.pages, folder, ...args])
    for (const result of [first, last]) {
      const walk = put(f.dir, result === last ? 'last.json' : 'first.json',
        JSON.stringify([{ ac: ['AC-1.1'], item: 'check', result, saw: 'sample', commit: 'c', judge: '程式', print: now }]))
      cli('take', evidence, walk)
    }
    const state = folder => cli('table', folder).split('\n').find(line => line.startsWith('| AC-1.1 ')).split('|')[3].trim()
    assert.equal(state(evidence), last, 'before the copy')
    // The same batches, written again so that file times and file names both run the other way.
    const copy = path.join(f.dir, 'copy'); mkdirSync(copy)
    const batches = readdirSync(evidence).filter(name => name.endsWith('.jsonl'))
      .map(name => ({ file: path.join(evidence, name), time: statSync(path.join(evidence, name), { bigint: true }).mtimeNs }))
      .sort((a, b) => a.time < b.time ? -1 : 1)
    assert.equal(batches.length, 2)
    batches.forEach(({ file }, at) => {
      const target = path.join(copy, 'batch-' + (batches.length - at) + '.jsonl'), stamp = 1_700_000_000 + batches.length - at
      writeFileSync(target, readFileSync(file)); utimesSync(target, stamp, stamp)
    })
    assert.equal(state(copy), last, 'after the copy')
  })
}

test('a separate walk cannot clear another folder’s failure until a joint recheck', t => {
  const f = fixture(t), joint = path.join(f.dir, 'joint'), separate = path.join(f.dir, 'separate')
  const cli = (verb, folder, ...args) => f.ok(process.execPath, ['tools/acceptance.mjs', verb, f.pages, folder, ...args])
  const print = JSON.parse(f.print())
  const add = (folder, item, result) => cli('take', folder, put(f.dir, item + '.json',
    JSON.stringify([{ ac: ['AC-1.1'], item, result, saw: item, commit: 'c', judge: '程式', print }])))
  add(joint, 'failure', '不過')
  add(separate, 'pass-a', '過')
  add(separate, 'pass-b', '過')
  cpSync(separate, joint, { recursive: true })
  assert.match(cli('table', joint), /AC-1.1 .* 不過 /)
  add(joint, 'recheck', '過')
  assert.match(cli('table', joint), /AC-1.1 .* 過 /)
})

test('the guard of the packed file list reads every files group', t => {
  const dir = mkdtempSync(path.join(tmpdir(), 'evidfix-guard-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const config = 'shell/window/app/electron-builder.config.cjs'
  cpSync(path.join(source, 'tools'), path.join(dir, 'tools'), { recursive: true })
  for (const file of ['tests/acceptance.test.mjs', config]) put(dir, file, readFileSync(path.join(source, file)))
  const guard = () => spawnSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^pack files filter', 'tests/acceptance.test.mjs'],
    { cwd: dir, encoding: 'utf8', env: environment() })
  const untouched = guard()
  assert.equal(untouched.status, 0, untouched.stdout)
  assert.match(untouched.stdout, /^# pass 1$/m, 'the guard test keeps its name and runs')
  const text = readFileSync(path.join(dir, config), 'utf8')
  const changed = text.replace(/\n  \],\n  extraResources:/, ",\n    { from: repo, to: '.', filter: ['web/unlisted.js'] }\n  ],\n  extraResources:")
  assert.notEqual(changed, text)
  writeFileSync(path.join(dir, config), changed)
  const after = guard()
  assert.notEqual(after.status, 0, 'an unlisted source in a second group went through')
  assert.match(after.stdout, /^# fail 1$/m)
  for (const key of ['extraFiles', 'files', 'extraResources']) {
    writeFileSync(path.join(dir, config), text.replace('mac: {', 'mac: { ' + key + ': ["other"],'))
    assert.notEqual(guard().status, 0, 'unlisted mac.' + key + ' went through')
  }
})

test('the executable carried beside the two programs is part of the fingerprint', t => {
  const f = fixture(t), bin = path.join(f.app, 'Contents/Resources/bin')
  const whole = f.print('--app', f.app)
  assert.equal(f.print(), whole, 'repository and app agree')
  appendFileSync(path.join(bin, 'rg'), 'y')
  assert.notEqual(f.print('--app', f.app), whole, 'one byte of rg in the app changes nothing')
  assert.equal(f.print(), whole, 'the repository did not change')
  appendFileSync(path.join(f.repo, RG), 'y')
  assert.equal(f.print(), f.print('--app', f.app), 'repository and app agree again')
  assert.notEqual(f.print(), whole)
})

test('the runtime is recorded by its version and its files are not hashed', t => {
  const f = fixture(t), whole = f.print('--app', f.app)
  assert.match(whole, /"45\.6\.1"/, 'no version in the output')
  assert.match(f.print(), /"45\.6\.1"/)
  appendFileSync(path.join(f.app, FRAMEWORK, 'Electron Framework'), 'y')
  assert.equal(f.print('--app', f.app), whole)
  put(path.join(f.app, FRAMEWORK), 'Resources/Info.plist', plist('45.6.2'))
  assert.match(f.print('--app', f.app), /"45\.6\.2"/)
})

test('a missing carried executable is an error, not a shorter fingerprint', t => {
  const f = fixture(t)
  rmSync(path.join(f.app, 'Contents/Resources/bin/rg'))
  assert.notEqual(f.run(process.execPath, ['tools/fingerprint.mjs', '--app', f.app]).status, 0)
})
