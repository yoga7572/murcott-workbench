// What the window calls itself, in the program that opens it. Electron is a stand-in here: nothing is shown.
import test from 'node:test'
import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { promisify } from 'node:util'

const repo = fileURLToPath(new URL('..', import.meta.url))
const main = path.join(repo, 'shell/window/main.mjs')

const ELECTRON = `
const seen = { handlers: [] }
const quiet = () => {}
export const app = { setName: name => { seen.name = name }, setPath: quiet, on: quiet, exit: code => process.exit(code), quit: quiet,
  commandLine: { appendSwitch: quiet }, requestSingleInstanceLock: () => true, getPreferredSystemLanguages: () => ['en'], whenReady: async () => {},
  dock: { setIcon: icon => { seen.dock = icon }, setBadge: quiet } }
export class BrowserWindow {
  constructor(options) {
    seen.title = options.title; seen.icon = options.icon
    seen.throttling = options.webPreferences.backgroundThrottling
  }
  once = quiet
  on = quiet
  webContents = { on: quiet, setWindowOpenHandler: quiet }
  async loadURL() { console.log('SEEN ' + JSON.stringify(seen)); process.exit(0) }
}
export const Menu = {}, Notification = class {}, dialog = {}, shell = {}, powerSaveBlocker = {}
export const screen = {}, desktopCapturer = {}, systemPreferences = {}
export const nativeTheme = { shouldUseDarkColors: false }
export const ipcMain = { handle: (name, handler) => {
  if (typeof handler !== 'function' || seen.handlers.includes(name)) throw Error('Invalid IPC handler: ' + name)
  seen.handlers.push(name)
} }
export const session = { defaultSession: { webRequest: { onBeforeRequest: quiet }, setPermissionRequestHandler: quiet, setPermissionCheckHandler: quiet } }
`

async function opened(t) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'murcott-face-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const at = name => path.join(dir, name)
  await writeFile(at('electron.mjs'), ELECTRON)
  await writeFile(at('hook.mjs'), `import { registerHooks } from 'node:module'
registerHooks({ resolve: (name, context, next) => name === 'electron'
  ? { url: ${JSON.stringify(pathToFileURL(at('electron.mjs')).href)}, shortCircuit: true } : next(name, context) })`)
  await writeFile(at('host.mjs'), 'console.log(JSON.stringify({ port: 1 })); process.stdin.on("end", () => process.exit()).resume()')
  const { stdout } = await promisify(execFile)(process.execPath, ['--import', pathToFileURL(at('hook.mjs')).href, main], {
    timeout: 20_000,
    env: { ...process.env, MURCOTT_WINDOW_HIDDEN: '', MURCOTT_WINDOW_STATE: at('state'), MURCOTT_HOST_SCRIPT: at('host.mjs'),
      MURCOTT_NODE: process.execPath }
  })
  return JSON.parse(stdout.split('SEEN ')[1])
}

test('AC-1.1.2: the window is titled Murcott and carries the Murcott picture, in the Dock too', async t => {
  const seen = await opened(t)
  assert.equal(seen.name, 'Murcott')
  assert.equal(seen.title, 'Murcott')
  const picture = path.join(repo, 'web/icon-512.png')
  assert.equal(seen.icon, picture)
  assert.equal(seen.dock, picture)
  assert.ok((await stat(picture)).size > 0)
})

test('AC-1.7.2/3: the normal window can process attention events after Cmd+H', async t => {
  assert.equal((await opened(t)).throttling, false)
})

test('The local window has separate handlers for board operations and confirming a linked answer', async t => {
  const { handlers } = await opened(t)
  for (const method of ['board', 'confirmItem']) {
    assert.ok(handlers.includes('murcott-window:' + method), 'Missing window handler for ' + method)
  }
})

test('AC-1.1.2: the page keeps that title and picture', async () => {
  const page = path.join(repo, 'desktop/src/renderer/local-index.html')
  const html = await readFile(page, 'utf8')
  assert.match(html, /<title>Murcott<\/title>/)
  const icon = html.match(/rel="icon"[^>]*href="([^"]+)"/)[1]
  assert.equal(path.resolve(path.dirname(page), icon), path.join(repo, 'web/icon.svg'))
})
