// The Murcott window: starts the host, opens one page on it, stops the host on close.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { BrowserWindow, app, dialog, session } from 'electron'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const env = process.env
const hidden = env.MURCOTT_WINDOW_HIDDEN === '1'
const stateDir = env.MURCOTT_WINDOW_STATE ?? path.join(repo, 'desktop/out/window-state')
mkdirSync(stateDir, { recursive: true })

app.setName('Murcott')
app.setPath('userData', path.join(stateDir, 'profile'))
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1')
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

  const window = new BrowserWindow({
    width: 1440,
    height: 900,
    title: 'Murcott',
    show: !hidden,
    webPreferences: { backgroundThrottling: !hidden, spellcheck: false }
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => {
    if (!event.url.startsWith(`${origin}/`)) event.preventDefault()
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
void app.whenReady().then(open)
