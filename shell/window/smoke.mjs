// Opens the real window hidden, walks every navigation entry, and records what broke.
// Run: node shell/window/smoke.mjs [output dir]. Exit 0 only when nothing fatal happened.
// Fatal: an uncaught exception, any console error, a crashed or failed-to-open entry, a TCP peer
// other than 127.0.0.1, a request the window had to block.
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const require = createRequire(path.join(repo, 'desktop/package.json'))
const { _electron } = require('playwright')
const out = path.resolve(process.argv[2] ?? path.join(repo, 'desktop/out/window-smoke'))
const shots = path.join(out, 'screens')
rmSync(shots, { recursive: true, force: true })
mkdirSync(shots, { recursive: true })
const state = mkdtempSync(path.join(tmpdir(), 'murcott-smoke-'))
// The machine may be heavily loaded: every wait is on a condition, with a generous ceiling.
const SLOW = 180_000

const app = await _electron.launch({
  executablePath: require('electron'),
  args: [path.join(here, 'main.mjs')],
  env: { ...process.env, MURCOTT_WINDOW_HIDDEN: '1', MURCOTT_LANGUAGES: 'en', MURCOTT_WINDOW_STATE: state, MURCOTT_DEMO: '1' },
  timeout: SLOW
})
const mainPid = app.process().pid
const problems = []
const warnings = []
const entries = []
const lsof = []
let current = 'startup'
const page = await app.firstWindow({ timeout: SLOW })
page.on('pageerror', (error) =>
  problems.push({ entry: current, kind: 'uncaught', text: String(error.stack ?? error) })
)
page.on('console', (message) => {
  const row = { entry: current, kind: 'console', text: message.text() }
  if (message.type() === 'error') problems.push(row)
  if (message.type() === 'warning') warnings.push(row)
})
page.on('crash', () => problems.push({ entry: current, kind: 'crash', text: 'renderer crashed' }))

function processTree(root) {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' })
    .split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean)
    .map(([, pid, ppid, comm]) => ({ pid: Number(pid), ppid: Number(ppid), comm }))
  const tree = rows.filter((row) => row.pid === root)
  for (const parent of tree) tree.push(...rows.filter((row) => row.ppid === parent.pid))
  return tree
}

function recordConnections(when) {
  const tree = processTree(mainPid)
  let text = ''
  try {
    const pids = tree.map((row) => row.pid).join(',')
    text = execFileSync('lsof', ['-nP', '-iTCP', '-a', '-p', pids], { encoding: 'utf8' })
  } catch (error) {
    text = error.stdout ?? ''
  }
  const lines = text.split('\n').slice(1).filter(Boolean)
  // NAME column: "127.0.0.1:1->127.0.0.1:2" or "127.0.0.1:1"
  const outside = lines.filter((line) => {
    const name = line.match(/TCP (\S+)/)?.[1] ?? ''
    return !name.split('->').every((end) => end.startsWith('127.0.0.1:'))
  })
  lsof.push({ when, processes: tree, text, connections: lines.length, outside })
}

const settle = async () => {
  // Quiet for 600 ms, or 15 s at most for pages that keep animating.
  await page.evaluate(
    () =>
      new Promise((resolve) => {
        const done = () => (observer.disconnect(), clearTimeout(quiet), clearTimeout(cap), resolve())
        const observer = new MutationObserver(() => {
          clearTimeout(quiet)
          quiet = setTimeout(done, 600)
        })
        let quiet = setTimeout(done, 600)
        const cap = setTimeout(done, 15_000)
        observer.observe(document.body, { childList: true, subtree: true, characterData: true })
      })
  )
}
const fingerprint = () => page.evaluate(() => document.body.innerHTML.length + document.body.innerText)
const slug = (text) => text.replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '').slice(0, 40)

/** Clicks one entry. Opened means the control says so (aria) or the page changed. */
async function visit(area, name, locator, { mayStayTheSame = false, position } = {}) {
  current = `${area}/${name}`
  const row = { area, name, opened: false, how: null, screenshot: null, errors: [] }
  const firstProblem = problems.length
  try {
    const before = await fingerprint()
    await locator.click({ timeout: 30_000, position })
    await settle()
    const marked = await locator
      .evaluate((el) =>
        ['aria-current', 'aria-selected', 'aria-expanded', 'aria-pressed', 'data-current'].some(
          (attribute) => ['true', 'page'].includes(el.getAttribute(attribute))
        )
      )
      .catch(() => false)
    row.how = marked ? 'marked' : (await fingerprint()) !== before ? 'changed' : mayStayTheSame ? 'clicked, nothing to change' : null
    row.opened = row.how !== null
    row.crashed = await page.locator('[data-chunk-recovery]').count()
  } catch (error) {
    row.errors.push(String(error.message).split('\n')[0])
  }
  const file = `${String(entries.length + 1).padStart(2, '0')}-${slug(area)}-${slug(name)}.png`
  await page.screenshot({ path: path.join(shots, file), timeout: 60_000 }).then(
    () => (row.screenshot = `screens/${file}`),
    (error) => row.errors.push(`screenshot: ${String(error.message).split('\n')[0]}`)
  )
  row.errors.push(...problems.slice(firstProblem).map((problem) => problem.text.slice(0, 600)))
  entries.push(row)
  console.log(`${row.opened && !row.errors.length ? 'ok  ' : 'FAIL'} ${current}`)
}

const names = (selector, attribute) =>
  page.locator(selector).evaluateAll(
    (els, attr) => els.filter((el) => el.offsetParent).map((el) => el.getAttribute(attr)),
    attribute
  )
const label = async (locator) =>
  (await locator.getAttribute('aria-label')) ?? (await locator.innerText()).split('\n')[0]
async function dismiss() {
  await page.keyboard.press('Escape')
  await settle()
}

let fatalStop = null
try {
  const rail = '[data-app-rail-item]'
  await page.locator(rail).first().waitFor({ timeout: SLOW })
  await page.locator('[data-worktree-id]').first().waitFor({ timeout: SLOW })
  await settle()
  await page.screenshot({ path: path.join(shots, '00-main.png') })
  entries.push({ area: 'main', name: 'main screen', opened: true, how: 'rail and workspace list present, so not the pairing page', screenshot: 'screens/00-main.png', errors: problems.map((problem) => problem.text.slice(0, 600)) })
  recordConnections('main screen')
  // First-run tip.
  const tip = page.locator('[role="dialog"] [data-slot="dialog-close"]')
  if (await tip.count()) {
    await tip.first().click()
    await settle()
    await page.screenshot({ path: path.join(shots, '00-main-tip-closed.png') })
  }

  // Pages hidden from the rail by default: tick them in its own Customize menu first.
  await page.locator('[data-app-rail-item="customize"]').click()
  await settle()
  // Below the separator is "hide the rail automatically", which would take the entries away.
  const boxes = page.locator('[role="menu"] [aria-checked="false"]:not([role="separator"] ~ *)')
  for (let left = await boxes.count(); left > 0; left -= 1) {
    if (!(await boxes.count())) break
    await boxes.first().click()
    await settle()
    if (!(await page.locator('[role="menu"]').count())) {
      await page.locator('[data-app-rail-item="customize"]').click()
      await settle()
    }
  }
  await dismiss()

  // Pages first. These two live on the workspace view only, so they come after a workspace is open.
  const onWorkspaceView = ['revealCurrent', 'workspaceBoard']
  const skip = ['account', 'workspaces', ...onWorkspaceView]
  for (const id of (await names(rail, 'data-app-rail-item')).filter((id) => !skip.includes(id))) {
    await visit('rail', id, page.locator(`[data-app-rail-item="${id}"]`))
    if (await page.locator('[role="menu"], [role="dialog"]').count()) await dismiss()
  }
  await visit('rail', 'workspaces', page.locator('[data-app-rail-item="workspaces"]'))
  if (!(await page.locator('[data-worktree-id]').first().isVisible().catch(() => false))) {
    await page.locator('[data-app-rail-item="workspaces"]').click()
    await settle()
  }

  // Left column: each section heading, its actions, and each workspace.
  for (const fold of await names('[data-sidebar-section-fold]', 'data-sidebar-section-fold')) {
    const button = page.locator(`[data-sidebar-section-fold="${fold}"]`)
    // On the heading's text: hovering brings up its action buttons, which can reach the middle.
    const position = { x: 12, y: 8 }
    await visit('left', `fold ${fold}`, button, { position })
    await button.click({ position })
    await settle()
  }
  await visit('left', 'search', page.getByRole('button', { name: /^(搜索|搜尋|Search) bots/i }))
  await dismiss()
  await visit('left', 'new bot menu', page.locator('[data-bot-new-menu]'))
  await dismiss()
  const guide = page.locator('[data-contextual-tour-target="setup-guide-entry"]')
  if (await guide.count()) {
    await visit('left', 'setup guide', guide)
    await dismiss()
  }
  for (const id of await names('[data-worktree-id]', 'data-worktree-id')) {
    await visit('left', `workspace ${id.split('/').at(-1)}`, page.locator(`[data-worktree-id="${id}"]`))
  }

  // Right panel tabs, with a workspace open.
  for (const id of await names('[data-activity-item-id]', 'data-activity-item-id')) {
    await visit('right', id, page.locator(`[data-activity-item-id="${id}"]`))
  }
  recordConnections('after the right panel')

  for (const id of onWorkspaceView) {
    const button = page.locator(`[data-app-rail-item="${id}"]`)
    // Revealing a row that is already in view changes nothing on screen, by design.
    await visit('rail', id, button, { mayStayTheSame: id === 'revealCurrent' })
    if ((await button.getAttribute('aria-pressed')) === 'true') {
      await button.click()
      await settle()
    }
  }

  // Settings.
  await visit('settings', 'account menu', page.locator('[data-app-rail-item="account"]'))
  await visit('settings', 'open settings', page.locator('[role="menuitem"]').filter({ hasText: /设置|設定|Settings/ }).first())
  // The first button is "back to the app"; the rest are pages and projects. Buttons with a data-slot
  // are not entries: the search field's, and the keyboard-only "skip to content" link.
  const settings = page.locator('[data-settings-sidebar] button:not([data-slot])')
  await settings.nth(1).waitFor({ timeout: 60_000 })
  const count = await settings.count()
  for (let index = 1; index < count; index += 1) {
    const button = settings.nth(index)
    await visit('settings', await label(button), button)
  }
  recordConnections('after settings')
} catch (error) {
  fatalStop = { entry: current, text: String(error.message) }
  await page.screenshot({ path: path.join(shots, '99-stopped.png') }).catch(() => {})
  console.log(`STOPPED at ${current}: ${error.message}`)
  if (!lsof.length) recordConnections('stopped')
}

const tree = processTree(mainPid)
await app.close()
const deadline = Date.now() + 30_000
const alive = () =>
  tree.filter(({ pid }) => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  })
while (alive().length && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 200))

const blockedLog = path.join(state, 'blocked.log')
const blocked = existsSync(blockedLog) ? readFileSync(blockedLog, 'utf8').trim().split('\n') : []
const unopened = entries.filter((entry) => entry.opened === false || entry.crashed)
const outside = lsof.flatMap((sample) => sample.outside)
const leftovers = alive()
const fatal = problems.length + unopened.length + outside.length + blocked.length + leftovers.length + (fatalStop ? 1 : 0)
if (existsSync(path.join(state, 'calls.jsonl'))) copyFileSync(path.join(state, 'calls.jsonl'), path.join(out, 'calls.jsonl'))
writeFileSync(path.join(out, 'smoke.json'), `${JSON.stringify({ fatal, opened: entries.filter((entry) => entry.opened).length, total: entries.length, stopped: fatalStop, entries, problems, blocked, leftovers, warnings }, null, 2)}\n`)
writeFileSync(path.join(out, 'lsof.txt'), lsof.map((sample) => `## ${sample.when}: ${sample.connections} sockets, ${sample.outside.length} outside 127.0.0.1\n${sample.processes.map((row) => `# ${row.pid} ${row.comm}`).join('\n')}\n${sample.text}`).join('\n'))
rmSync(state, { recursive: true, force: true })
console.log(`fatal ${fatal}: ${problems.length} errors, ${unopened.length} not opened, ${outside.length} outside connections, ${blocked.length} blocked requests, ${leftovers.length} processes left`)
process.exit(fatal === 0 ? 0 : 1)
