// Adds a folder as a project the way a person does: the Add project button, the folder browser, Add.
//   node shell/window/project-walk.mjs <out dir> <folder>
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const require = createRequire(path.join(repo, 'desktop/package.json'))
const { _electron } = require('playwright')
const out = path.resolve(process.argv[2]), folder = path.resolve(process.argv[3])
mkdirSync(out, { recursive: true })
const state = process.env.WALK_STATE ?? mkdtempSync(path.join(tmpdir(), 'murcott-walk-'))
const SLOW = 180_000, log = [], t0 = Date.now()
const say = (...a) => { const s = String(Date.now() - t0).padStart(6) + ' ' + a.join(' '); log.push(s); console.log(s) }
// WALK_START=<start.sh>: opened the way a person opens it, on the state in MURCOTT_HOME.
const start = process.env.WALK_START
const app = await _electron.launch({ executablePath: start ?? require('electron'), args: start ? [] : [path.join(here, 'main.mjs')],
  env: { ...process.env, MURCOTT_WINDOW_HIDDEN: '1', MURCOTT_LANGUAGES: 'en', ...(start ? {} : { MURCOTT_WINDOW_STATE: state }) }, timeout: SLOW })
const page = await app.firstWindow({ timeout: SLOW })
const problems = []
page.on('pageerror', e => problems.push('uncaught: ' + String(e.stack ?? e).slice(0, 400)))
page.on('console', m => { if (m.type() === 'error') problems.push('console: ' + m.text().slice(0, 400)) })
const shot = async name => { await page.screenshot({ path: path.join(out, name + '.png') }); say('shot', name) }
const pause = ms => new Promise(r => setTimeout(r, ms))
// What a person could click or type into right now, so the next step can be chosen from the real page.
const controls = () => page.evaluate(() => [...document.querySelectorAll('[role=dialog] button, [role=dialog] input, [role=dialog] [role=option], [role=dialog] [role=treeitem], [role=dialog] [role=row], [role=menu] [role=menuitem]')]
  .filter(e => e.offsetParent !== null).slice(0, 60).map(e => (e.tagName + ':' + (e.getAttribute('aria-label') ?? e.placeholder ?? e.innerText ?? '').trim().replace(/\s+/g, ' ').slice(0, 50))))
let ok = false
try {
  await page.getByRole('button', { name: 'Add project' }).first().waitFor({ timeout: SLOW })
  await shot('01-empty')
  // WALK_FROM=open: the project is already there (WALK_STATE); every step is given.
  if (process.env.WALK_FROM !== 'open') {
    await page.getByRole('button', { name: 'Add project' }).first().click()
    await pause(1500); await shot('02-after-add-project'); say('controls', JSON.stringify(await controls()))
  }
  const steps = (process.env.WALK_STEPS ?? '').split('|').filter(Boolean)
  for (const [i, step] of steps.entries()) {
    const [verb, ...rest] = step.split(':'), arg = rest.join(':').replace('{folder}', folder)
    if (verb === 'click') await page.getByText(arg, { exact: true }).first().click({ timeout: 30_000 })
    else if (verb === 'button') await page.getByRole('button', { name: arg }).first().click({ timeout: 30_000 })
    else if (verb === 'exact') await page.getByRole('button', { name: arg, exact: true }).first().click({ timeout: 30_000 })
    else if (verb === 'fill') { const [label, value] = arg.split('='); await page.getByPlaceholder(label).first().fill(value.replace('{folder}', folder)) }
    else if (verb === 'label') { const [label, value] = arg.split('='); await page.getByLabel(label).first().fill(value) }
    else if (verb === 'menu') say('menu', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('[role=menuitem], [role=option], [role=menu] button, [data-radix-popper-content-wrapper] button')].filter(e => e.offsetParent !== null).map(e => (e.getAttribute('aria-label') ?? e.innerText).trim().replace(/\s+/g, ' ').slice(0, 50)))))
    else if (verb === 'item') await page.getByRole('menuitem', { name: arg }).first().click({ timeout: 30_000 })
    else if (verb === 'term') { await page.locator('.xterm:visible').first().click(); await page.keyboard.type(arg, { delay: 15 }) }
    else if (verb === 'say') { await page.locator('[contenteditable=true]:visible, textarea:visible').last().click(); await page.keyboard.type(arg, { delay: 10 }) }
    else if (verb === 'dialog') await page.locator('[role=dialog] button').filter({ hasText: new RegExp('^\\s*' + arg + '\\s*$') }).first().click({ timeout: 30_000 })
    else if (verb === 'open') await page.getByLabel(arg).first().click({ force: true, timeout: 30_000 })
    else if (verb === 'sleep') await pause(Number(arg))
    else if (verb === 'labels') say('labels', JSON.stringify(await page.evaluate(() => [...document.querySelectorAll('button[aria-label], [role=tab]')].filter(e => e.offsetParent !== null).map(e => (e.getAttribute('aria-label') ?? e.innerText).trim().slice(0, 40)))))
    else if (verb === 'type') await page.keyboard.type(arg, { delay: 10 })
    else if (verb === 'press') await page.keyboard.press(arg)
    else if (verb === 'wait') await page.getByText(arg, { exact: true }).first().waitFor({ timeout: SLOW })
    await pause(1500); await shot(`03-step-${i + 1}`); say('after', step, JSON.stringify(await controls()))
  }
  ok = true
} catch (e) { say('ERROR', String(e.stack ?? e).slice(0, 500)); await shot('99-error').catch(() => {}) }
await app.close()
if (existsSync(path.join(state, 'calls.jsonl'))) copyFileSync(path.join(state, 'calls.jsonl'), path.join(out, 'calls.jsonl'))
writeFileSync(path.join(out, 'walk.json'), JSON.stringify({ ok, problems, log }, null, 1))
if (!process.env.WALK_STATE) rmSync(state, { recursive: true, force: true })
say('done ok=' + ok, 'problems', problems.length)
