// What Murcott.app does by itself. The app is a stand-in here: this Node, and programs that are scripts.
import test from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { BUNDLE, PROGRAM } from '../shell/window/bundle.mjs'
import { installPrograms } from '../shell/window/install.mjs'
import { createPacked, menuTemplate, stopAll } from '../shell/window/packed.mjs'
import { trouble, troublePage } from '../shell/window/trouble.mjs'
import { wordsFor } from '../shell/window/words.mjs'
import { macOnly } from './platform.mjs'

const repo = fileURLToPath(new URL('..', import.meta.url))
const program = (path, text) => { writeFileSync(path, '#!/bin/sh\n' + text); chmodSync(path, 0o755); return path }
// Short, because the backend's socket lives in it.
function place(t) {
  const root = realpathSync(mkdtempSync('/tmp/mwa-'))
  t.after(() => { spawnSync('/bin/chmod', ['-R', 'u+rwx', root]); rmSync(root, { recursive: true, force: true }) })
  return root
}
function programs(root) {
  mkdirSync(join(root, 'res/bin'), { recursive: true })
  return { 'herdr-core': program(join(root, 'res/bin/herdr-core'), 'echo no >&2; exit 1\n'), 'murcott-term': program(join(root, 'res/bin/murcott-term'), 'echo term\n') }
}
function app(t, more = {}) {
  const root = place(t), from = programs(root), notes = [], home = join(root, 'home')
  const env = { PATH: '/usr/bin:/bin', HOME: root, MURCOTT_HOME: home, ...more.env }
  const packed = createPacked({ repo, resources: join(root, 'res'), program: process.execPath, note: row => notes.push(row),
    askPath: async () => '/theirs/bin:/usr/bin', find: async () => null, ...more, env })
  return { root, from, notes, home, env, packed }
}

test('AC-1.9.1: a program that is the same is never written again', { skip: macOnly('installs and signs an app with codesign') }, async t => {
  const root = place(t), home = join(root, 'home'), from = programs(root), core = join(home, 'bin', PROGRAM)
  assert.deepEqual(await installPrograms({ from, home }), { 'herdr-core': 'installed', 'murcott-term': 'installed' })
  const written = statSync(core).ino
  assert.deepEqual(await installPrograms({ from, home, inUse: () => assert.fail('nothing to ask') }), { 'herdr-core': 'same', 'murcott-term': 'same' })
  assert.equal(statSync(core).ino, written)
})

test('AC-1.9.1: a newer program waits until no terminal runs, at the same path; its hash is written down', { skip: macOnly('installs and signs an app with codesign') }, async t => {
  const root = place(t), home = join(root, 'home'), from = programs(root), core = join(home, 'bin', PROGRAM)
  await installPrograms({ from, home })
  const old = readFileSync(core, 'utf8'), sums = readFileSync(join(home, 'bin/SHA256SUMS'), 'utf8')
  program(from['herdr-core'], 'echo newer\n')
  assert.deepEqual(await installPrograms({ from, home, inUse: async () => true }), { 'herdr-core': 'kept', 'murcott-term': 'same' })
  assert.equal(readFileSync(core, 'utf8'), old); assert.equal(readFileSync(join(home, 'bin/SHA256SUMS'), 'utf8'), sums)
  assert.deepEqual(await installPrograms({ from, home, inUse: async () => false }), { 'herdr-core': 'replaced', 'murcott-term': 'same' })
  assert.match(readFileSync(core, 'utf8'), /newer/)
  assert.equal(spawnSync('/usr/bin/shasum', ['-a', '256', '-c', 'SHA256SUMS'], { cwd: join(home, 'bin') }).status, 0)
})

test('AC-1.9.3: the backend is in a bundle called Murcott, signed, with its reasons and no Dock icon', { skip: macOnly('installs and signs an app with codesign') }, async t => {
  const root = place(t), home = join(root, 'home'), from = programs(root), app = join(home, 'bin', BUNDLE)
  // A program macOS can really run, as the backend is.
  copyFileSync('/usr/bin/true', from['herdr-core'])
  await installPrograms({ from, home })
  assert.equal(basename(app), 'Murcott.app', 'macOS shows the name of the file')
  const info = JSON.parse(spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).stdout)
  assert.deepEqual([info.CFBundleDisplayName, info.CFBundleName, info.CFBundleIdentifier, info.LSUIElement], ['Murcott', 'Murcott', 'app.murcott.terminals', true])
  for (const folder of ['Desktop', 'Documents', 'Downloads']) assert.match(info[`NS${folder}FolderUsageDescription`], new RegExp(folder + ' folder'))
  // What a CLI in a terminal may want: without a reason macOS ends it. As in the backend's own releases.
  assert.deepEqual(Object.keys(info).filter(key => key.endsWith('UsageDescription')).map(key => key.slice(2, -16)).sort(), ['AppleEvents', 'BluetoothAlways',
    'Calendars', 'CalendarsFullAccess', 'Camera', 'Contacts', 'DesktopFolder', 'DocumentsFolder', 'DownloadsFolder', 'LocalNetwork', 'Microphone',
    'NetworkVolumes', 'PhotoLibrary', 'Reminders', 'RemindersFullAccess', 'RemovableVolumes', 'SystemAdministration'])
  assert.equal(spawnSync('/usr/bin/codesign', ['--verify', '--strict', app]).status, 0)
  assert.match(spawnSync('/usr/bin/codesign', ['-dv', app], { encoding: 'utf8' }).stderr, /Identifier=app\.murcott\.terminals[^]*Signature=adhoc/)
  assert.equal(spawnSync(join(home, 'bin', PROGRAM)).status, 0)
})

test('AC-1.9.3: the reasons are in both kinds of Chinese too, and count when the bundle is compared', { skip: macOnly('installs and signs an app with codesign') }, async t => {
  const root = place(t), home = join(root, 'home'), from = programs(root), app = join(home, 'bin', BUNDLE)
  copyFileSync('/usr/bin/true', from['herdr-core'])
  await installPrograms({ from, home })
  const read = file => JSON.parse(spawnSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents', file)], { encoding: 'utf8' }).stdout)
  const strings = language => `Resources/${language}.lproj/InfoPlist.strings`, info = read('Info.plist'), reasons = Object.keys(info).filter(key => key.endsWith('UsageDescription')).sort()
  assert.equal(info.CFBundleDevelopmentRegion, 'en', 'else every other language is told in Chinese')
  for (const [language, starts] of [['zh-Hant', '你在 Murcott 終端裡跑的程式要'], ['zh-Hans', '你在 Murcott 终端里运行的程序要']]) {
    const words = read(strings(language))
    assert.deepEqual(Object.keys(words).sort(), reasons, language)
    for (const key of reasons) assert.ok(words[key].startsWith(starts) && words[key].endsWith('。'), key)
  }
  // The same words: neither written nor signed again.
  const files = ['Info.plist', strings('zh-Hant'), strings('zh-Hans'), '_CodeSignature/CodeResources', 'MacOS/herdr-core'].map(file => join(app, 'Contents', file))
  const states = () => files.map(file => { const { ino, mtimeMs, ctimeMs } = statSync(file); return [ino, mtimeMs, ctimeMs] })
  const before = states()
  assert.equal((await installPrograms({ from, home, inUse: () => assert.fail('nothing to ask') }))['herdr-core'], 'same')
  assert.deepEqual(states(), before)
  // Other words, though signed as they should be, are replaced.
  const older = join(app, 'Contents', strings('zh-Hant')), wanted = readFileSync(older, 'utf8')
  writeFileSync(older, wanted.replace('麥克風', '話筒'))
  assert.equal(spawnSync('/usr/bin/codesign', ['--force', '--sign', '-', app]).status, 0)
  assert.equal((await installPrograms({ from, home }))['herdr-core'], 'replaced')
  assert.equal(readFileSync(older, 'utf8'), wanted)
})

test('a damaged bundle is made again with the signature it had; one from before the bundle goes when nothing runs from it', { skip: macOnly('installs and signs an app with codesign') }, async t => {
  const root = place(t), home = join(root, 'home'), from = programs(root), core = join(home, 'bin', PROGRAM), bare = join(home, 'bin/herdr-core')
  copyFileSync('/usr/bin/true', from['herdr-core'])
  mkdirSync(join(home, 'bin'), { recursive: true }); program(bare, '')
  assert.equal((await installPrograms({ from, home, inUse: async () => true }))['herdr-core'], 'installed')
  assert.ok(existsSync(bare), 'a backend that runs starts its terminals with that file')
  const signature = () => /CDHash=\w+/.exec(spawnSync('/usr/bin/codesign', ['-dvvv', join(home, 'bin', BUNDLE)], { encoding: 'utf8' }).stderr)?.[0]
  const before = signature()
  assert.ok(before)
  writeFileSync(core, 'broken')
  assert.equal((await installPrograms({ from, home }))['herdr-core'], 'replaced')
  assert.equal(existsSync(bare), false)
  assert.equal(signature(), before)
})

test('a program that is missing on both sides is named; one that is installed is used', { skip: macOnly('installs and signs an app with codesign') }, async t => {
  const root = place(t), home = join(root, 'home'), from = programs(root)
  rmSync(from['herdr-core'])
  await assert.rejects(installPrograms({ from, home }), error => error.program === 'herdr-core' && /herdr-core is not there/.test(error.message))
  program(from['herdr-core'], ''); await installPrograms({ from, home }); rmSync(from['herdr-core'])
  assert.equal((await installPrograms({ from, home }))['herdr-core'], 'kept')
})

test('AC-1.8.3: each step that fails says which one it was, and nothing after it is tried', { skip: macOnly('installs and signs an app with codesign') }, async t => {
  const failing = async made => { try { await made.packed.start() } catch (error) { return error } assert.fail('it started') }
  const long = await failing(app(t, { env: { MURCOTT_HOME: '/' + 'a'.repeat(64) } }))
  assert.equal(long.step, 'home'); assert.match(long.message, /too long/)

  const shut = app(t); mkdirSync(shut.home, { mode: 0o500 })
  assert.equal((await failing(shut)).step, 'home')

  const bare = app(t); rmSync(bare.from['murcott-term'])
  const missing = await failing(bare)
  assert.deepEqual([missing.step, missing.program], ['programs', 'murcott-term'])

  const pageless = app(t, { repo: '/nowhere' })
  assert.equal((await failing(pageless)).step, 'page')

  const dead = await failing(app(t))
  if (existsSync(join(repo, 'desktop/out/window/local-index.html'))) {
    assert.equal(dead.step, 'backend'); assert.match(dead.message, /terminal backend did not start/)
    assert.doesNotMatch(dead.message, /\n\s+at /, 'words, not a stack')
  } else assert.equal(dead.step, 'page')
})

test('the Node for hooks is one path in the home that runs a script, whatever the app is called', async t => {
  const made = app(t)
  await made.packed.start().catch(() => {})
  const said = spawnSync(join(made.home, 'bin/murcott-node'), ['-e', 'console.log(process.env.ELECTRON_RUN_AS_NODE, process.argv[1])', "it's"], { env: {}, encoding: 'utf8' })
  assert.equal(said.stdout, "1 it's\n")
})

test('the host names that Node to its hooks, and what it starts is not told to be a Node', () => {
  const said = spawnSync(process.execPath, ['--import', join(repo, 'shell/window/as-node.mjs'), '-p', '[process.execPath, process.env.ELECTRON_RUN_AS_NODE].join()'],
    { env: { MURCOTT_NODE: '/home/bin/murcott-node', ELECTRON_RUN_AS_NODE: '1' }, encoding: 'utf8' })
  assert.equal(said.stdout, '/home/bin/murcott-node,\n')
})

test('the page that says what is wrong names the part and what to do in Chinese and in English, the details and the log, as text', () => {
  for (const step of ['home', 'programs', 'page', 'backend', 'host', 'host-gone']) {
    const said = trouble({ step, error: Error('<b>why</b>'), home: '/h', log: '/h/window/desk.log' })
    const page = decodeURIComponent(troublePage(said))
    for (const words of [said.zh.title, said.zh.fix, said.en.title, said.en.fix]) assert.ok(words && page.includes(words.replace('&', '&amp;')), step)
    assert.match(said.zh.title + said.zh.fix, /[\u4e00-\u9fff]{4}/); assert.doesNotMatch(said.en.title + said.en.fix, /[\u4e00-\u9fff]/)
    assert.ok(page.indexOf(said.zh.fix) < page.indexOf(said.en.title) && page.indexOf('What to do') < page.indexOf('Details</h2>'))
    assert.match(page, /&lt;b&gt;why&lt;\/b&gt;/); assert.match(page, /\/h\/window\/desk\.log/)
  }
  const part = trouble({ step: 'programs', error: Object.assign(Error('x'), { program: 'herdr-core' }) })
  assert.match(part.zh.title, /herdr-core/); assert.match(part.en.title, /herdr-core/)
})

test('Stop All asks once with the list; only a yes ends anything, and a failure is said', async () => {
  const run = async (response, fail, words = wordsFor(['en-TW'])) => {
    const calls = [], asked = []
    const backend = async (...words) => { calls.push(words.join(' ')); if (words[0] === fail) throw Error('it did not'); return '1 terminal still running:\n  t1  claude' }
    const done = await stopAll({ backend, window: () => null, words, dialog: { showMessageBox: async o => { asked.push(o); return { response } } } })
    return { done, calls, asked }
  }
  const no = await run(1)
  assert.deepEqual([no.done, no.calls, no.asked.length], [false, ['list'], 1])
  assert.match(no.asked[0].detail, /t1 {2}claude/); assert.equal(no.asked[0].buttons[no.asked[0].defaultId], 'Cancel')
  const yes = await run(0)
  assert.deepEqual([yes.done, yes.calls], [true, ['list', 'stop --yes']])
  const failed = await run(0, 'stop')
  assert.equal(failed.done, false, 'the app stays open'); assert.match(failed.asked.at(-1).detail, /it did not/)
  const hant = (await run(1, null, wordsFor(['zh-Hant-TW']))).asked[0]
  assert.deepEqual([hant.message, hant.buttons], ['要停掉全部終端並結束 Murcott 嗎？', ['全部停掉並結束', '取消']])
  assert.equal(hant.detail, '還有 1 個終端在跑：\n  t1  claude\n\n在裡面跑的東西會一起結束。')
})

test('the app menu has both ways to leave, in the language of the Mac', () => {
  for (const [languages, quit, all] of [
    [['zh-Hant-TW', 'en-TW'], '結束 Murcott', '停掉全部終端並結束…'], [['zh-HK'], '結束 Murcott', '停掉全部終端並結束…'],
    [['zh-Hans-TW', 'zh-Hant-TW'], '退出 Murcott', '停止全部终端并退出…'], [['zh-CN'], '退出 Murcott', '停止全部终端并退出…'],
    [['en-TW', 'zh-Hant-TW'], 'Quit Murcott', 'Stop All Terminals and Quit…'], [['ja-JP'], 'Quit Murcott', 'Stop All Terminals and Quit…'],
    [[], 'Quit Murcott', 'Stop All Terminals and Quit…']]) {
    const items = menuTemplate({ stopAll() {}, words: wordsFor(languages) })[0].submenu
    assert.equal(items.find(item => item.role === 'quit').label, quit, languages.join())
    assert.equal(items.find(item => item.id === 'stop-all').label, all, languages.join())
  }
  const [en, ...others] = [['en'], ['zh-Hant'], ['zh-Hans']].map(languages => Object.keys(wordsFor(languages)))
  for (const other of others) assert.deepEqual(other, en)
})

test('a page is packed only when it is from this commit without changes, or when that is asked for', t => {
  const root = place(t), out = join(root, 'desktop/out/window'), env = { PATH: '/usr/bin:/bin', HOME: root, MURCOTT_BUILT_REPO: root, GIT_CONFIG_GLOBAL: '/dev/null' }
  const git = (...words) => assert.equal(spawnSync('git', ['-c', 'user.name=a', '-c', 'user.email=a@example.com', ...words], { cwd: root, env }).status, 0)
  const from = (args, more) => { const r = spawnSync('/bin/bash', [join(repo, 'shell/window/built-from.sh'), ...args], { env: { ...env, ...more }, encoding: 'utf8' }); return { code: r.status, out: r.stdout.trim(), err: r.stderr } }
  const refused = (why, more) => { const r = from(['check'], more); assert.equal(r.code, 1, why); assert.match(r.err, why); assert.match(r.err, /build\.sh.*MURCOTT_PACK_ANYWAY=1/) }
  mkdirSync(out, { recursive: true }); writeFileSync(join(root, '.gitignore'), 'out/\n'); writeFileSync(join(root, 'a'), '1')
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'one')
  refused(/not written down/)
  from(['write', from(['now']).out])
  assert.deepEqual(from(['check']), { code: 0, out: '', err: '' })
  writeFileSync(join(root, 'a'), '2'); from(['write', from(['now']).out])
  refused(/not committed/)
  git('commit', '-qam', 'two')
  from(['write', from(['now']).out]); git('commit', '-q', '--allow-empty', '-m', 'three')
  refused(/the page is from \w{9}, and this is \w{9}/)
  assert.equal(from(['check'], { MURCOTT_PACK_ANYWAY: '1' }).code, 0)
  assert.match(readFileSync(join(repo, 'shell/window/build.sh'), 'utf8'), /built-from\.sh" write/)
  assert.match(readFileSync(join(repo, 'tools/pack-app.sh'), 'utf8'), /^shell\/window\/built-from\.sh check$/m)
})

test('About shows the version the host answers with', () => {
  const { version } = JSON.parse(readFileSync(join(repo, 'shell/window/app/package.json'), 'utf8'))
  assert.match(readFileSync(join(repo, 'core/rpc/absent.mjs'), 'utf8'), new RegExp(`appVersion: '${version.replaceAll('.', '\\.')}'`))
})
