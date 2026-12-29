// Walks what start.sh and stop.sh promise, in real windows on a real backend: a terminal goes on while the
// window is closed, the tab comes back with what was said meanwhile, there is one backend however often it
// is started, and stop.sh ends it all.
//   MURCOTT_HOME=<short folder> node shell/window/launch-walk.mjs <out dir> <a git folder>
// The home is the walk's own (install-core.sh first); it refuses one that already has a window's state. A home on the desktop
// makes macOS refuse its terminals the files there; MURCOTT_WINDOW_STATE keeps the state apart from it.
//   WALK_APP=<Murcott.app>  the same walk with the app: no install-core.sh, and its menu ends the terminals
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { findCore } from '../../core/terminal/core-process.mjs'
import { coreSocket } from '../../core/terminal/herdr.mjs'
import { BUNDLE, PROGRAM, isBundleOf } from './bundle.mjs'
import { SESSION, coreEnv, homeOf, findCoreProgram, findTermProgram } from './home.mjs'
import { fingerprint, samePrint, programHash } from '../../tools/fingerprint.mjs'

const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.resolve(here, '../..')
const { _electron } = createRequire(path.join(repo, 'desktop/package.json'))('playwright')
const out = path.resolve(process.argv[2]), folder = path.resolve(process.argv[3]), home = homeOf()
if (!process.env.MURCOTT_HOME) throw Error('MURCOTT_HOME: a folder of the walk\'s own')
const state = process.env.MURCOTT_WINDOW_STATE ?? path.join(home, 'window')
if (existsSync(state)) throw Error('this state was used before: ' + state)
mkdirSync(out, { recursive: true })
const packed = process.env.WALK_APP ? path.resolve(process.env.WALK_APP) : null
const opener = packed ? path.join(packed, 'Contents/MacOS/Murcott') : path.join(here, 'start.sh'), opens = packed ? 'the app' : 'start.sh'
const env = { ...process.env, MURCOTT_BACKGROUND_LAUNCH: '1', MURCOTT_WINDOW_HIDDEN: '1', MURCOTT_LANGUAGES: 'en' }, SLOW = 180_000, t0 = Date.now(), log = [], failed = []
const say = (...a) => { const s = String(Date.now() - t0).padStart(7) + ' ' + a.join(' '); log.push(s); console.log(s) }
async function walkPrint() {
  try {
    const print = fingerprint({ repo, app: packed })
    if (!packed) {
      if (!await isBundleOf(path.join(home, 'bin', BUNDLE), print['herdr-core'])) throw Error('Installed backend differs from the product')
      if (programHash(path.join(home, 'bin/murcott-term')) !== print['murcott-term']) throw Error('Installed terminal differs from the product')
      const actualCore = findCoreProgram({ home }), actualTerm = findTermProgram({ home, repo })
      if (actualCore !== path.join(home, 'bin', PROGRAM) && programHash(actualCore) !== print['herdr-core']) throw Error('Selected backend differs from the product')
      if (programHash(actualTerm) !== print['murcott-term']) throw Error('Selected terminal differs from the product')
    }
    return print
  } catch (error) { say('No product fingerprint:', error.message); return null }
}
const initialPrint = await walkPrint()
const items = [], shots = []
// `ac`: the acceptance items this check speaks for. They go to results.json, one row for each check.
// A failure goes there also when it speaks for none.
const check = (name, ok, more = '', ac = []) => { say(ok ? 'ok  ' : 'FAIL', name, more); if (!ok) failed.push(name)
  if (ac.length || !ok) items.push({ ac, item: name, result: ok ? '過' : '不過', saw: more, screens: shots.slice(-1) }) }
// What the walk is to answer. One that was never reached is written down as not seen, not left out.
const ASKED = ['AC-1.1.1', 'AC-1.5.1', 'AC-1.5.3']
const pause = ms => new Promise(r => setTimeout(r, ms))
const until = async (what, f, ms = 60_000) => { for (const end = Date.now() + ms; Date.now() < end; await pause(300)) if (await f()) return true; say('waited in vain for', what); return false }
const backend = () => findCore({ session: SESSION, env: coreEnv(process.env, home) })
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const processes = text => execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n')
  .filter(row => row.includes(text)).map(row => row.trim())
// The seconds make this walk's own processes findable.
const seconds = 600 + Math.floor(Math.random() * 9000), sleeper = () => processes('sleep ' + seconds).filter(row => /^\d+ (\/bin\/)?sleep \d+$/.test(row))
const screen = address => spawnSync(process.env.MURCOTT_CORE ?? path.join(home, 'bin', PROGRAM), ['read', address, '--lines', '60'], { env: coreEnv(process.env, home), encoding: 'utf8' }).stdout

async function open() {
  // Made-up devices: the page is to be refused the microphone without the real one being looked for.
  const app = await _electron.launch({ executablePath: opener, args: packed ? ['--use-fake-device-for-media-stream'] : [], env, timeout: SLOW })
  let page
  try {
    page = await app.firstWindow({ timeout: SLOW })
    await page.setViewportSize({ width: 1440, height: 900 })
    // The first-run tip can already be modal when Playwright attaches.
    // Until then Add project is visible but absent from the accessibility tree.
    const add = page.getByRole('button', { name: 'Add project', exact: true }).first()
    const tip = page.getByRole('button', { name: 'Got it', exact: true }).first()
    await add.or(tip).first().waitFor({ timeout: SLOW })
    if (await tip.waitFor({ timeout: 5000 }).then(() => true, () => false)) {
      await tip.click(); await tip.waitFor({ state: 'hidden' }); say('a tip was put away')
    }
    await add.waitFor({ timeout: SLOW })
    return { app, page, shot: async name => { await page.screenshot({ path: path.join(out, name + '.png') }); shots.push(name + '.png'); say('shot', name) } }
  } catch (error) {
    // The caller only acquires this app on a successful return.
    await page?.screenshot({ path: path.join(out, 'open-error.png'), timeout: 5000 }).catch(() => {})
    await app.close().catch(() => {})
    throw error
  }
}

let at = null, written = null
const before = existsSync(path.join(homedir(), 'murcott'))
try {
  at = await open()
  const first = await backend()
  if (packed) written = statSync(path.join(home, 'bin', PROGRAM)).ino
  check(`a. ${opens} opened a window on a backend`, Boolean(first), 'backend process ' + first?.pid, ['AC-1.1.1'])
  // Whom macOS asks for: the program that runs, in a bundle that is called Murcott.
  if (!process.env.MURCOTT_CORE || packed) {
    const running = execFileSync('/bin/ps', ['-p', String(first?.pid), '-o', 'comm='], { encoding: 'utf8' }).trim(), app = path.join(home, 'bin', BUNDLE)
    check('a. the backend runs from its bundle', running === path.join(home, 'bin', PROGRAM), running)
    const name = key => execFileSync('/usr/bin/plutil', ['-extract', key, 'raw', path.join(app, 'Contents/Info.plist')], { encoding: 'utf8' }).trim()
    check('a. the bundle is called Murcott', path.basename(app) === 'Murcott.app' && name('CFBundleDisplayName') === 'Murcott', name('CFBundleIdentifier'))
    check('a. its signature is whole', spawnSync('/usr/bin/codesign', ['--verify', '--strict', app]).status === 0)
  }
  const button = name => at.page.locator('[role=dialog]').getByRole('button', { name }).first()
  await at.page.getByRole('button', { name: 'Add project' }).first().click()
  await at.page.getByText('Browse folder…').first().click()
  await pause(1500)
  await at.page.getByPlaceholder('Type to filter or enter a path').fill(folder)
  await pause(1500) // Enter goes to a folder that was looked up, so not at once.
  await at.page.keyboard.press('Enter'); await pause(1500)
  await button('Select folder').click(); await button('Add Git Project').click()
  await pause(4000); await at.shot('a1-project')
  say('dialog', JSON.stringify(await at.page.evaluate(() => [...document.querySelectorAll('[role=dialog] button')].map(b => b.innerText.trim()).filter(Boolean))))
  const term = () => at.page.locator('.xterm:visible').first()
  if (!await term().count()) await at.page.getByText(process.env.WALK_WORKSPACE ?? 'master', { exact: true }).first().click()
  await term().waitFor({ timeout: 60_000 }); await pause(3000); await term().click()
  await at.page.keyboard.type(`echo MARK-1; (for n in {1..12}; do sleep 1; echo MARK-CLOSED-$n; done) & sleep ${seconds}`, { delay: 15 }); await at.page.keyboard.press('Enter')
  check('a. the command runs in the tab', await until('the sleep', () => sleeper().length === 1), sleeper().join())
  await pause(1000); await at.shot('a2-mark')

  const live = async () => (await coreSocket(first.socket).call('terminal.list', { all: false })).terminals.filter(t => t.state === 'live')
  const was = (await live()).map(t => t.address).join()
  await at.app.close(); at = null
  check('b. the window is closed', processes(packed ? opener : path.join(here, 'main.mjs')).length === 0)
  await pause(15_000)
  check('c. the backend goes on', alive(first.pid)); check('c. the sleep goes on', sleeper().length === 1, sleeper().join())

  at = await open()
  check('d. the same backend, not a second one', (await backend())?.pid === first.pid)
  const back = await until('the tab', () => term().count(), 20_000)
  if (!back) await at.page.getByText(process.env.WALK_WORKSPACE ?? 'master', { exact: true }).first().click()
  await term().waitFor({ timeout: 60_000 }); await pause(4000); await at.shot('d-back')
  // A new terminal in an old tab looks the same on the page: the backend says which one it is.
  const terminals = await live(), are = terminals.map(t => t.address).join()
  check('d. the tab is there again, on the same terminal', back && are === was, `on the page: ${back}; terminals before: ${was}, now: ${are}`, ['AC-1.5.1'])
  const said = terminals.map(t => screen(t.address)).join('\n')
  const displayed = await term().evaluate(x => [...x.querySelectorAll('.xterm-rows > div, .xterm-accessibility-tree > div')]
    .map(line => line.innerText.trim()).join('\n'))
  const complete = text => /^MARK-1$/m.test(text) && /^MARK-CLOSED-12$/m.test(text)
  const detail = 'backend: ' + complete(said) + ', visible pane: ' + complete(displayed)
  if (!displayed && complete(said)) {
    say('Review the canvas in d-back.png', detail)
    items.push({ ac: ['AC-1.5.3'], item: 'visible terminal output', result: '沒驗到', saw: detail, screens: ['d-back.png'] })
  } else check('d. the terminal shows output from before and during close', complete(said) && complete(displayed), detail, ['AC-1.5.3'])
  const windows = () => at.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)

  const again = spawnSync(packed ? opener : '/bin/bash', packed ? [] : [opener], { env, encoding: 'utf8', timeout: SLOW })
  check(`f. ${opens} again answers that it is open`, again.status === 0 && /already open/.test(again.stdout), again.stdout.trim())
  check('f. one backend, one window', (await backend())?.pid === first.pid && await windows() === 1)

  // The host makes the place at its start; the person's own home folder gets nothing.
  check('h. the folders of bots are in the home, or where they were asked for', existsSync(process.env.MURCOTT_BOTS_HOME ?? path.join(home, 'bots')) &&
    (!process.env.MURCOTT_BOTS_HOME || !existsSync(path.join(home, 'bots'))))
  check('h. nothing new in the home folder', existsSync(path.join(homedir(), 'murcott')) === before)

  if (packed) await walkApp(first)
  else await walkStop(first)
  check('e. nothing answers any more', await backend() === null)
} catch (error) {
  check('the walk', false, String(error.stack ?? error).slice(0, 600))
  await at?.shot('99-error').catch(() => {})
}
async function walkStop(first) {
  await at.app.close(); at = null
  const stop = spawnSync('/bin/bash', [path.join(here, 'stop.sh')], { env, encoding: 'utf8', timeout: SLOW })
  say('stop.sh said', JSON.stringify(stop.stdout + stop.stderr))
  check('e. stop.sh ended the backend and the sleep', stop.status === 0 && !alive(first.pid) && await until('its end', () => sleeper().length === 0, 10_000))
}
// What only the app has: its own two programs, a Node that needs no other, and the menu.
async function walkApp(first) {
  const bin = path.join(home, 'bin'), hash = file => createHash('sha256').update(readFileSync(file)).digest('hex')
  const carried = name => hash(path.join(packed, 'Contents/Resources/bin', name))
  check('g. the two programs are in place, made from those the app carries',
    await isBundleOf(path.join(bin, BUNDLE), carried('herdr-core')) && hash(path.join(bin, 'murcott-term')) === carried('murcott-term'))
  check('g. their hashes are written down', spawnSync('/usr/bin/shasum', ['-a', '256', '-c', 'SHA256SUMS'], { cwd: bin }).status === 0)
  // The way a hook of a CLI calls it.
  const node = spawnSync(path.join(bin, 'murcott-node'), ['-e', 'process.stdout.write(process.version)'], { env: {}, encoding: 'utf8' })
  check('g. murcott-node runs a script without any Node on PATH', /^v24\./.test(node.stdout), node.stdout + node.stderr)
  // What the host would write for a CLI, called the way the CLI does: it reports, and opens nothing.
  const app = path.join(packed, 'Contents/Resources/app'), hooks = path.join(out, "hook's dir"), spool = path.join(hooks, 'spool')
  const wrote = spawnSync(path.join(bin, 'murcott-node'), ['--import', pathToFileURL(path.join(app, 'shell/window/as-node.mjs')).href, '--input-type=module', '-e',
    `const { writeHookSettings } = await import(${JSON.stringify(pathToFileURL(path.join(app, 'core/seat/hooks.mjs')).href)})
    console.log(writeHookSettings({ dir: ${JSON.stringify(hooks)}, spool: ${JSON.stringify(spool)} }).scriptPath + (process.env.ELECTRON_RUN_AS_NODE ?? ''))`],
    { env: { MURCOTT_NODE: path.join(bin, 'murcott-node') }, encoding: 'utf8' })
  const hook = spawnSync(wrote.stdout.trim(), [], { env: { MURCOTT_SEAT: 's1', MURCOTT_HOOK_SPOOL: spool }, input: '{"hook_event_name":"Stop"}', timeout: 30_000 })
  check('g. a hook reports through it', hook.status === 0 && readdirSync(spool).filter(name => name.endsWith('.json')).length === 1, wrote.stderr)
  const host = processes('core/rpc/main.mjs').filter(row => row.includes(packed + '/'))
  check('g. the host runs from the app', host.length === 1, String(host.length))
  const info = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(packed, 'Contents/Info.plist')], { encoding: 'utf8' }))
  const reasons = Object.keys(info).filter(key => key.endsWith('UsageDescription')).sort()
  check('i. it gives reasons for the three folders only', reasons.join() === ['Desktop', 'Documents', 'Downloads'].map(name => `NS${name}FolderUsageDescription`).join(), reasons.join())
  const said = language => { const file = path.join(packed, `Contents/Resources/${language}.lproj/InfoPlist.strings`)
    return existsSync(file) && JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', file], { encoding: 'utf8' })) }
  check('i. and gives them in Chinese, to those who read it', info.CFBundleDevelopmentRegion === 'en' && ['zh-Hant', 'zh_TW', 'zh-Hans', 'zh_CN'].every(language => reasons.every(key => /終端|终端/.test(said(language)[key]))), said('zh-Hant')[reasons[0]])
  check('i. the page is refused the microphone', await at.page.evaluate(() => navigator.mediaDevices.getUserMedia({ audio: true }).then(() => 'given', error => error.name)) === 'NotAllowedError')
  const { commit } = JSON.parse(readFileSync(path.join(packed, 'Contents/Resources/app/package.json'), 'utf8')), rows = readFileSync(path.join(state, 'desk.log'), 'utf8').split('\n')
  check('i. the first line of the log names the commit', /^[0-9a-f]{40}\+?$/.test(commit) && JSON.parse(rows[0]).commit === commit, commit)
  const menu = await at.app.evaluate(({ Menu, app }) => [app.getName(), app.getVersion(), ...Menu.getApplicationMenu().items.map(top =>
    top.label + ': ' + top.submenu.items.map(item => item.label).filter(Boolean).join(', '))])
  say('menu', JSON.stringify(menu))
  // Nobody is there to answer: the questions are kept and answered here.
  await at.app.evaluate(({ dialog }) => { globalThis.asked = []; globalThis.answer = 1
    dialog.showMessageBox = async (...args) => { globalThis.asked.push(args.at(-1)); return { response: globalThis.answer } } })
  const choose = answer => at.app.evaluate(({ Menu }, answer) => { globalThis.answer = answer; Menu.getApplicationMenu().getMenuItemById('stop-all').click() }, answer)
  const asked = () => at.app.evaluate(() => globalThis.asked)
  await choose(1)
  const question = await until('the question', async () => (await asked()).length === 1) ? (await asked())[0] : null
  check('e. the menu asks first and says what runs', /1 terminal still running/.test(question?.detail), JSON.stringify(question))
  await pause(1500)
  check('e. Cancel ends nothing', alive(first.pid) && sleeper().length === 1)
  check('g. opening again wrote herdr-core only once', statSync(path.join(bin, PROGRAM)).ino === written)
  const gone = new Promise(done => at.app.process().once('exit', done))
  await choose(0); await gone; at = null
  check('e. the menu ended the backend and the sleep, and the app', !alive(first.pid) && await until('its end', () => sleeper().length === 0, 10_000))
  check('e. no process of the app is left', await until('their end', () => processes(packed + '/').length === 0, 10_000), processes(packed + '/').join(' | ').slice(0, 300))
}
await at?.app.close().catch(() => {})
if (failed.length) spawnSync('/bin/bash', [path.join(here, 'stop.sh')], { env })
for (const ac of ASKED) if (!items.some(row => row.ac.includes(ac))) items.push({ ac: [ac], item: 'not reached', result: '沒驗到', saw: failed.at(-1) ?? '', screens: shots.slice(-1) })
const commit = packed ? JSON.parse(readFileSync(path.join(packed, 'Contents/Resources/app/package.json'), 'utf8')).commit
  : execFileSync('git', ['-C', repo, 'describe', '--always', '--abbrev=40', '--dirty=+'], { encoding: 'utf8' }).trim()
const finalPrint = await walkPrint()
const print = samePrint(initialPrint, finalPrint) ? finalPrint : null
if (!print) say('Walk evidence is not tied to a product: fingerprint unavailable or changed')
writeFileSync(path.join(out, 'walk.log'), log.join('\n') + '\n')
writeFileSync(path.join(out, 'results.json'), JSON.stringify(items.map(row => ({ ...row, commit, print, judge: '程式' })), null, 1) + '\n')
say(failed.length ? 'FAILED ' + failed.length : 'all passed')
process.exitCode = failed.length ? 1 : 0
