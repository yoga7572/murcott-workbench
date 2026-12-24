// The Murcott window: starts the host, opens one page on it, stops the host on close. The terminals are
// not the host's: they live in the backend start.sh found or started, and go on.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { BrowserWindow, Notification, app, dialog, ipcMain, powerSaveBlocker, session, shell } from 'electron'
import { createDesk } from './desk.mjs'
import { homeOf, placesOf } from './home.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const env = process.env
const icon = path.join(repo, 'web/icon-512.png')
const hidden = env.MURCOTT_WINDOW_HIDDEN === '1'
const stateDir = env.MURCOTT_WINDOW_STATE ?? placesOf(homeOf(env)).window
mkdirSync(stateDir, { recursive: true, mode: 0o700 })

app.setName('Murcott')
app.setPath('userData', path.join(stateDir, 'profile'))
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1')
// Chromium lets a page nobody has looked at for five minutes run its timers once a minute. That is when
// it has to say that somebody waits.
app.commandLine.appendSwitch('disable-features', 'IntensiveWakeUpThrottling')
if (hidden) app.setActivationPolicy?.('accessory')

function startHost(token) {
  const script = env.MURCOTT_HOST_SCRIPT ?? path.join(repo, 'core/rpc/main.mjs')
  const args = ['--static', path.join(repo, 'desktop/out/window')]
  args.push('--calls', path.join(stateDir, 'calls.jsonl'))
  // The host keeps its port here, so the page's own saved state (language, theme, layout) survives a restart.
  args.push('--state', path.join(stateDir, 'host'))
  // The example projects instead of the user's own: for the smoke run and for looking around.
  if (env.MURCOTT_DEMO === '1') args.push('--demo')
  const child = spawn(env.MURCOTT_NODE ?? 'node', [script, ...args], {
    env: { ...env, MURCOTT_HOST_TOKEN: token },
    stdio: ['pipe', 'pipe', 'inherit']
  })
  const ready = new Promise((resolve, reject) => {
    child.once('error', reject)
    child.once('exit', (code) => reject(new Error(`host exited before it was ready (${code})`)))
    createInterface({ input: child.stdout }).once('line', (line) => resolve(JSON.parse(line)))
  })
  return { child, ready }
}

app.on('window-all-closed', () => app.quit())
// Two hosts on one state would write over each other. The second start shows the first one's window.
const first = app.requestSingleInstanceLock()
if (!first) {
  console.log('Murcott is already open on this state; its window was brought to the front.')
  app.exit(0)
}
let window = null
app.on('second-instance', () => {
  if (!window || window.isDestroyed() || hidden) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
})
async function open() {
  const token = randomBytes(32).toString('base64url')
  const host = startHost(token)
  app.on('will-quit', () => host.child.kill())
  let port
  try {
    ;({ port } = await host.ready)
  } catch (error) {
    console.error(`murcott window: ${error.message}`)
    app.exit(1)
    return
  }
  host.child.once('exit', () => app.quit())

  const origin = `http://127.0.0.1:${port}`
  const allowed = (url) => {
    const { protocol, host: urlHost } = new URL(url)
    return ['devtools:', 'data:', 'blob:'].includes(protocol) || urlHost === `127.0.0.1:${port}`
  }
  session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
    const cancel = !allowed(details.url)
    if (cancel) appendFileSync(path.join(stateDir, 'blocked.log'), `${details.url}\n`)
    callback({ cancel })
  })

  // One line per call, without what was said in it: what the window was asked to do, and what became of it.
  const note = row => {
    try { appendFileSync(path.join(stateDir, 'desk.log'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n') } catch {}
  }
  const desk = createDesk({ electron: { Notification, shell, app, powerSaveBlocker }, window: () => window,
    origin: () => origin, hidden, note })
  app.on('will-quit', desk.close)
  for (const [name, call] of Object.entries(desk.calls)) {
    ipcMain.handle('murcott-window:' + name, (event, ...args) => {
      if (event.senderFrame !== window?.webContents.mainFrame || !event.senderFrame.url.startsWith(`${origin}/`)) throw Error('not for this page')
      return call(...args)
    })
  }

  // A title bar on macOS has no picture; the Dock and Cmd+Tab have this one instead of Electron's.
  app.dock?.setIcon(icon)
  window = new BrowserWindow({
    width: 1440,
    height: 900,
    title: 'Murcott',
    icon,
    show: !hidden,
    webPreferences: { backgroundThrottling: !hidden, spellcheck: false, preload: path.join(here, 'preload.cjs') }
  })
  // A link leaves for the system browser; the window itself never goes anywhere but its own page.
  window.webContents.setWindowOpenHandler(({ url }) => {
    void desk.calls.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('will-navigate', (event) => {
    if (event.url.startsWith(`${origin}/`)) return
    event.preventDefault()
    void desk.calls.openExternal(event.url)
  })
  // The page holds the window open while a file has unsaved changes. Without an answer here the
  // window could not be closed at all, so the person is asked; a hidden window (a test run) leaves.
  window.webContents.on('will-prevent-unload', (event) => {
    const leave = hidden || dialog.showMessageBoxSync(window, { type: 'question', buttons: ['Leave', 'Stay'], defaultId: 1,
      cancelId: 1, message: 'There are unsaved changes.', detail: 'Leave without saving them?' }) === 0
    if (leave) event.preventDefault()
  })
  // The token travels in the fragment, which is never sent to a server or written to a log.
  await window.loadURL(`${origin}/local-index.html#t=${token}`)
}

// Not a top-level await: Electron holds `ready` back until this module has finished loading.
if (first) void app.whenReady().then(open)
