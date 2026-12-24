// Walks what start.sh and stop.sh promise, in real windows on a real backend: a terminal goes on while the
// window is closed, the tab comes back with what was said meanwhile, there is one backend however often it
// is started, and stop.sh ends it all.
//   MURCOTT_HOME=<short folder> node shell/window/launch-walk.mjs <out dir> <a git folder>
// The home is the walk's own (install-core.sh first); it refuses one that already has a window's state. A home on the desktop
// makes macOS refuse its terminals the files there; MURCOTT_WINDOW_STATE keeps the state apart from it.
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { findCore } from '../../core/terminal/core-process.mjs'
import { coreSocket } from '../../core/terminal/herdr.mjs'
import { SESSION, coreEnv, homeOf } from './home.mjs'

const here = path.dirname(fileURLToPath(import.meta.url)), repo = path.resolve(here, '../..')
const { _electron } = createRequire(path.join(repo, 'desktop/package.json'))('playwright')
const out = path.resolve(process.argv[2]), folder = path.resolve(process.argv[3]), home = homeOf()
if (!process.env.MURCOTT_HOME) throw Error('MURCOTT_HOME: a folder of the walk\'s own')
const state = process.env.MURCOTT_WINDOW_STATE ?? path.join(home, 'window')
if (existsSync(state)) throw Error('this state was used before: ' + state)
mkdirSync(out, { recursive: true })
const env = { ...process.env, MURCOTT_WINDOW_HIDDEN: '1' }, SLOW = 180_000, t0 = Date.now(), log = [], failed = []
const say = (...a) => { const s = String(Date.now() - t0).padStart(7) + ' ' + a.join(' '); log.push(s); console.log(s) }
const check = (name, ok, more = '') => { say(ok ? 'ok  ' : 'FAIL', name, more); if (!ok) failed.push(name) }
const pause = ms => new Promise(r => setTimeout(r, ms))
const until = async (what, f, ms = 60_000) => { for (const end = Date.now() + ms; Date.now() < end; await pause(300)) if (await f()) return true; say('waited in vain for', what); return false }
const backend = () => findCore({ session: SESSION, env: coreEnv(process.env, home) })
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }
const processes = text => execFileSync('/bin/ps', ['-axo', 'pid=,command='], { encoding: 'utf8', maxBuffer: 1 << 26 }).split('\n')
  .filter(row => row.includes(text)).map(row => row.trim())
// The seconds make this walk's own processes findable.
const seconds = 600 + Math.floor(Math.random() * 9000), sleeper = () => processes('sleep ' + seconds).filter(row => /^\d+ (\/bin\/)?sleep \d+$/.test(row))
const screen = address => spawnSync(process.env.MURCOTT_CORE ?? path.join(home, 'bin/herdr-core'), ['read', address, '--lines', '60'], { env: coreEnv(process.env, home), encoding: 'utf8' }).stdout

async function open() {
  const app = await _electron.launch({ executablePath: path.join(here, 'start.sh'), args: [], env, timeout: SLOW })
  const page = await app.firstWindow({ timeout: SLOW })
  await page.getByRole('button', { name: 'Add project' }).first().waitFor({ timeout: SLOW })
  return { app, page, shot: async name => { await page.screenshot({ path: path.join(out, name + '.png') }); say('shot', name) } }
}

let at = null
try {
  at = await open()
  const first = await backend()
  check('a. start.sh opened a window on a backend', Boolean(first), 'backend process ' + first?.pid)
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
  await at.page.keyboard.type(`echo MARK-1; ls; (sleep 8; echo MARK-WHILE-CLOSED) & sleep ${seconds}`, { delay: 15 }); await at.page.keyboard.press('Enter')
  check('a. the command runs in the tab', await until('the sleep', () => sleeper().length === 1), sleeper().join())
  await pause(1000); await at.shot('a2-mark')

  await at.app.close(); at = null
  check('b. the window is closed', processes(path.join(here, 'main.mjs')).length === 0)
  await pause(10_000)
  check('c. the backend goes on', alive(first.pid)); check('c. the sleep goes on', sleeper().length === 1, sleeper().join())

  at = await open()
  check('d. the same backend, not a second one', (await backend())?.pid === first.pid)
  if (!await until('the tab', () => term().count(), 20_000)) await at.page.getByText(process.env.WALK_WORKSPACE ?? 'master', { exact: true }).first().click()
  await term().waitFor({ timeout: 60_000 }); await pause(4000); await at.shot('d-back')
  const { terminals } = await coreSocket(first.socket).call('terminal.list', { all: false })
  const said = terminals.filter(t => t.state === 'live').map(t => screen(t.address)).join('\n')
  check('d. the terminal has MARK-1 and what came while closed', /^MARK-1$/m.test(said) && /^MARK-WHILE-CLOSED$/m.test(said))
  const windows = () => at.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().length)

  const again = spawnSync('/bin/bash', [path.join(here, 'start.sh')], { env, encoding: 'utf8', timeout: SLOW })
  check('f. start.sh again answers that it is open', again.status === 0 && /already open/.test(again.stdout), again.stdout.trim())
  check('f. one backend, one window', (await backend())?.pid === first.pid && await windows() === 1)

  await at.app.close(); at = null
  const stop = spawnSync('/bin/bash', [path.join(here, 'stop.sh')], { env, encoding: 'utf8', timeout: SLOW })
  say('stop.sh said', JSON.stringify(stop.stdout + stop.stderr))
  check('e. stop.sh ended the backend and the sleep', stop.status === 0 && !alive(first.pid) && await until('its end', () => sleeper().length === 0, 10_000))
  check('e. nothing answers any more', await backend() === null)
} catch (error) {
  check('the walk', false, String(error.stack ?? error).slice(0, 600))
  await at?.shot('99-error').catch(() => {})
}
await at?.app.close().catch(() => {})
if (failed.length) spawnSync('/bin/bash', [path.join(here, 'stop.sh')], { env })
writeFileSync(path.join(out, 'walk.log'), log.join('\n') + '\n')
say(failed.length ? 'FAILED ' + failed.length : 'all passed')
process.exitCode = failed.length ? 1 : 0
