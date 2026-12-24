// Opens the window, opens a workspace, and uses its terminal pane like a person would.
//   node shell/window/term-walk.mjs <out dir> [workspace name]
// Which terminals the host has is the caller's choice (MURCOTT_TERMINALS=echo, or a Core socket).
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const require = createRequire(path.join(repo, 'desktop/package.json'))
const { _electron } = require('playwright')
const out = path.resolve(process.argv[2]), workspace = process.argv[3] ?? 'main'
const lines = (process.env.WALK_LINES ?? 'hello murcott').split('|')
mkdirSync(out, { recursive: true })
const state = process.env.WALK_STATE ?? mkdtempSync(path.join(tmpdir(), 'murcott-walk-'))
const SLOW = 120_000
const log = [], t0 = Date.now()
const say = (...a) => { const s = String(Date.now() - t0).padStart(6) + ' ' + a.join(' '); log.push(s); console.log(s) }

const app = await _electron.launch({ executablePath: require('electron'), args: [path.join(here, 'main.mjs')],
  env: { ...process.env, MURCOTT_WINDOW_HIDDEN: '1', MURCOTT_LANGUAGES: 'en', MURCOTT_WINDOW_STATE: state }, timeout: SLOW })
const page = await app.firstWindow({ timeout: SLOW })
const problems = []
page.on('pageerror', e => problems.push('uncaught: ' + String(e.stack ?? e).slice(0, 400)))
page.on('console', m => { if (m.type() === 'error') problems.push('console: ' + m.text().slice(0, 400)) })
const shot = async name => { await page.screenshot({ path: path.join(out, name + '.png') }); say('shot', name) }
const pause = ms => new Promise(r => setTimeout(r, ms))
// What the terminal shows, read from the terminal widget itself (it draws on a canvas).
const screenText = () => page.evaluate(() => [...document.querySelectorAll('.xterm')].map(x => {
  const rows = x.querySelector('.xterm-rows'), a11y = x.querySelector('.xterm-accessibility-tree')
  return { rows: rows?.innerText?.trim().slice(-600) ?? null, a11y: a11y?.innerText?.trim().slice(-600) ?? null,
    box: (r => [Math.round(r.width), Math.round(r.height)])(x.getBoundingClientRect()) }
}))
let ok = false
try {
  await page.getByText(workspace, { exact: true }).first().waitFor({ timeout: SLOW })
  await shot('01-start')
  await page.getByText(workspace, { exact: true }).first().click()
  say('clicked workspace', workspace)
  const term = page.locator('.xterm:visible').first()
  try { await term.waitFor({ state: 'visible', timeout: 45_000 }) } catch { say('no terminal after opening the workspace') }
  await pause(1500); await shot('02-workspace')
  if (await term.count()) {
    say('terminal', JSON.stringify(await screenText()))
    await term.click()
    for (const [i, line] of lines.entries()) {
      await page.keyboard.type(line, { delay: 15 }); await page.keyboard.press('Enter')
      await pause(Number(process.env.WALK_WAIT ?? 1500)); await shot('03-typed-' + (i + 1))
      say('after', JSON.stringify(line), JSON.stringify(await screenText()))
    }
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].setSize(1100, 700))
    await pause(2000); await shot('04-resized'); say('resized', JSON.stringify(await screenText()))
    ok = true
  }
} catch (e) { say('ERROR', String(e.stack ?? e).slice(0, 600)); await shot('99-error').catch(() => {}) }
await app.close()
if (existsSync(path.join(state, 'calls.jsonl'))) copyFileSync(path.join(state, 'calls.jsonl'), path.join(out, 'calls.jsonl'))
if (existsSync(path.join(state, 'blocked.log'))) copyFileSync(path.join(state, 'blocked.log'), path.join(out, 'blocked.log'))
writeFileSync(path.join(out, 'walk.json'), JSON.stringify({ ok, workspace, problems, log }, null, 1))
if (!process.env.WALK_STATE) rmSync(state, { recursive: true, force: true })
say('done ok=' + ok, 'problems', problems.length)
process.exit(ok ? 0 : 1)
