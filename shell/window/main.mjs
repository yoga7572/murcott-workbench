// The Murcott window: starts the host, opens one page on it, stops the host on close. The terminals are
// not the host's: they live in the backend that start.sh, or packed.mjs in Murcott.app, found or started, and go on.
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createInterface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { BrowserWindow, Menu, Notification, app, desktopCapturer, dialog, ipcMain, nativeTheme, powerSaveBlocker, screen, session, shell, systemPreferences } from 'electron'
import { createDesk } from './desk.mjs'
import { connectItems } from '../../core/items/channel.mjs'
import { boardWindow } from '../../core/board/service.mjs'
import { windowPages } from '../../core/project-links/window-pages.mjs'
import { homeOf, placesOf } from './home.mjs'
import { createPacked, menuTemplate, stopAll, writable } from './packed.mjs'
import { trouble, troublePage } from './trouble.mjs'
import { wordsFor } from './words.mjs'
import { createFirstRun } from './first-run.mjs'
import { createWindowGuide } from './onboarding.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../..')
const env = process.env
const linkedSource = env.MURCOTT_ITEM_SOURCE
delete env.MURCOTT_ITEM_SOURCE
const icon = path.join(repo, 'web/icon-512.png')
const hidden = env.MURCOTT_WINDOW_HIDDEN === '1' || env.MURCOTT_BACKGROUND_LAUNCH === '1'
let stateError = null
// Murcott.app: nobody reads what is printed, so whatever goes wrong is said in a window.
const inApp = app.isPackaged === true
// A trial is an opt-in package, not a setting inherited by other apps or the CLI.
// The default separates both the Electron profile and the backend socket, while
// an explicit test home still wins.
const trial = inApp && JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8')).murcottTrial === true
if (trial && !env.MURCOTT_HOME) env.MURCOTT_HOME = homeOf(env, true)
const stateDir = findStateDir()
function findStateDir() {
  try {
    const dir = env.MURCOTT_WINDOW_STATE ?? placesOf(homeOf(env)).window
    inApp ? writable(dir) : mkdirSync(dir, { recursive: true, mode: 0o700 })
    return dir
  } catch (error) {
    if (!inApp) throw error
    // Somewhere to open the window that says so; packed.mjs comes upon the same error.
    stateError = error
    return mkdtempSync(path.join(tmpdir(), 'murcott-'))
  }
}
// One line per call, without what was said in it: what the window was asked to do, and what became of it.
const note = row => {
  try { appendFileSync(path.join(stateDir, 'desk.log'), JSON.stringify({ at: new Date().toISOString(), ...row }) + '\n') } catch {}
}
const packed = inApp ? createPacked({ repo, resources: process.resourcesPath, program: process.execPath, env, note }) : null

app.setName(trial ? 'Murcott Trial' : 'Murcott')
app.setPath('userData', path.join(stateDir, 'profile'))
app.commandLine.appendSwitch('disable-background-networking')
app.commandLine.appendSwitch('host-resolver-rules', 'MAP * ~NOTFOUND , EXCLUDE 127.0.0.1')
// Chromium lets a page nobody has looked at for five minutes run its timers once a minute. That is when
// it has to say that somebody waits.
app.commandLine.appendSwitch('disable-features', 'IntensiveWakeUpThrottling')
if (hidden) app.setActivationPolicy?.('accessory')

// In the app its last words are waited for. Not for 'close': what the host started may hold the pipe open.
const ended = (child, then) => child.once('exit', code => packed ? setTimeout(then, 200, code) : then(code))
function startHost(token) {
  const script = env.MURCOTT_HOST_SCRIPT ?? path.join(repo, 'core/rpc/main.mjs')
  const args = ['--static', path.join(repo, 'desktop/out/window')]
  args.push('--calls', path.join(stateDir, 'calls.jsonl'))
  // The host keeps its port here, so the page's own saved state (language, theme, layout) survives a restart.
  args.push('--state', path.join(stateDir, 'host'))
  // The example projects instead of the user's own: for the smoke run and for looking around.
  if (env.MURCOTT_DEMO === '1') args.push('--demo')
  const child = spawn(env.MURCOTT_NODE ?? 'node', [...packed?.hostArguments ?? [], script, ...args], {
    env: { ...env, MURCOTT_HOST_TOKEN: token, MURCOTT_DESKTOP_BOARDS: '1', MURCOTT_LINKED_ITEMS: linkedSource ? '1' : '' },
    stdio: ['pipe', 'pipe', packed ? 'pipe' : 'inherit', 'ipc']
  })
  let said = '' // the end of what it wrote about itself
  child.stderr?.setEncoding('utf8').on('data', text => { process.stderr.write(text); said = (said + text).slice(-4000) })
  const ready = new Promise((resolve, reject) => {
    child.once('error', reject)
    ended(child, (code) => reject(new Error(`host exited before it was ready (${code})\n${said}`.trim())))
    if (packed) setTimeout(() => reject(new Error(`host was not ready after 60 seconds\n${said}`.trim())), 60_000).unref()
    createInterface({ input: child.stdout }).once('line', (line) => resolve(JSON.parse(line)))
  })
  return { child, ready, said: () => said }
}

app.on('window-all-closed', () => app.quit())
// Two hosts on one state would write over each other. The second start shows the first one's window.
const first = app.requestSingleInstanceLock()
if (!first) {
  console.log('Murcott is already open on this state; its window was brought to the front.')
  app.exit(0)
}
let window = null
let firstRun = null
function toFront() {
  if (firstRun) return firstRun.toFront()
  if (!window || window.isDestroyed() || hidden) return
  if (window.isMinimized()) window.restore()
  window.show()
  window.focus()
}
app.on('second-instance', toFront)
if (packed) app.on('activate', toFront) // the app was opened again in the Finder or the Dock
let leaving = false
app.on('will-quit', () => { leaving = true })

// Says in a window of its own what went wrong. The page's window, if there is one, stays: it may hold unsaved text.
async function say(step, error) {
  if (leaving) return
  let home
  try { home = homeOf(env) } catch {}
  const what = trouble({ step, error, home, log: path.join(stateDir, 'desk.log') })
  note({ step, failed: what.en.title, error: what.details })
  console.error(`murcott window: ${what.en.title}: ${what.details}`)
  const told = new BrowserWindow({ width: 720, height: 680, title: 'Murcott', icon, show: !hidden, webPreferences: { javascript: false } })
  window ??= told
  await told.loadURL(troublePage(what))
}
async function open() {
  // The page cannot request media. The main process owns explicit, foreground-only activity recording.
  const media = permission => ['media', 'display-capture'].includes(permission)
  session.defaultSession.setPermissionRequestHandler((_contents, permission, answer) => answer(!media(permission)))
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => !media(permission))
  // The person's languages as set in macOS, best liked first. The page alone would only be told the one
  // Chromium has a file for.
  const languages = env.MURCOTT_LANGUAGES?.split(',') ?? app.getPreferredSystemLanguages()
  if (packed) {
    const { backend } = packed, words = wordsFor(languages)
    const { version, commit } = JSON.parse(readFileSync(path.join(repo, 'package.json'), 'utf8'))
    note({ step: 'open', version, commit })
    app.setAboutPanelOptions({ applicationVersion: version, version: commit.replace(/^(.{9})[^+]*/, '$1') })
    Menu.setApplicationMenu(Menu.buildFromTemplate(menuTemplate({ words,
      stopAll: async () => { if (await stopAll({ backend, dialog, words, window: () => window?.isDestroyed() ? null : window })) app.quit() }
    })))
    if (stateError) return say('home', stateError)
    try { Object.assign(env, await packed.start()) } catch (error) { return say(error.step, error) }
  }
  const token = randomBytes(32).toString('base64url')
  const host = startHost(token)
  app.on('will-quit', () => host.child.kill())
  let port
  try {
    ;({ port } = await host.ready)
  } catch (error) {
    if (packed) { host.child.kill(); return say('host', error) }
    console.error(`murcott window: ${error.message}`)
    app.exit(1)
    return
  }
  ended(host.child, code => {
    if (!packed || leaving) return app.quit()
    void say('host-gone', Error(`host exited (${code})\n${host.said()}`.trim()))
  })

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

  const desk = createDesk({ electron: { Notification, shell, app, powerSaveBlocker }, window: () => window,
    origin: () => origin, hidden, note })
  app.on('will-quit', desk.close)
  const board = boardWindow(host.child, async detail => {
    if (hidden || !window?.isVisible()) return false
    const chinese = languages[0]?.startsWith('zh')
    const answer = await dialog.showMessageBox(window, { type: 'question',
      message: chinese ? '确认将这张卡交给 ' + detail.agent + '？' : 'Send this card to ' + detail.agent + '?',
      detail: [detail.executable, detail.cwd || detail.pane, detail.text].filter(Boolean).join('\n\n'),
      buttons: chinese ? ['取消', '确认发送'] : ['Cancel', 'Send'],
      defaultId: 0, cancelId: 0, noLink: true })
    return answer.response === 1
  }, () => { if (window && !window.isDestroyed()) window.webContents.send('murcott-window:board-changed') })
  const confirmItem = linkedSource ? connectItems(host.child, linkedSource, async detail => {
    const words = wordsFor(languages)
    const answer = await dialog.showMessageBox(window, { type: 'question', message: words.recordQuestion,
      detail: detail + '\n\n' + words.recordScope, buttons: [words.no, words.record],
      defaultId: 0, cancelId: 0, noLink: true })
    return answer.response === 1
  }) : () => null
  const projectPages = windowPages(host.child, async name => {
    const result = await dialog.showOpenDialog(window, {
      properties: ['openDirectory'], message: wordsFor(languages).projectPages(name)
    })
    return result.canceled ? null : result.filePaths[0]
  })
  // The renderer cannot supply a path or options. Return only the directory chosen by the user.
  const pickLocalProject = async () => {
    const result = await dialog.showOpenDialog(window, { properties: ['openDirectory'] })
    return result.canceled ? null : result.filePaths[0] ?? null
  }
  firstRun = createFirstRun({ screen, file: path.join(stateDir, 'first-run.json'), hidden, env,
    window: () => window, note })
  const guide = createWindowGuide({ window: () => window, hidden, stateDir, languages,
    electron: { desktopCapturer, dialog, screen, shell, systemPreferences } })
  for (const [name, call] of Object.entries({ ...desk.calls, ...guide.calls, board, confirmItem, projectPages, pickLocalProject,
    firstRunClaim: firstRun.claim, firstRunCardShown: firstRun.cardShown, firstRunStage: firstRun.stage })) {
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
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1c1c1d' : '#fffcf7',
    show: firstRun.show,
    // The renderer dispatches pending questions and releases the wake lock. If Cmd+H
    // suspends it, both actions wait for the user to bring the window back.
    webPreferences: { backgroundThrottling: false, spellcheck: false, preload: path.join(here, 'preload.cjs'),
      additionalArguments: ['--murcott-languages=' + languages.join(','), '--murcott-first-run=' + firstRun.due,
        '--murcott-guide=' + (!hidden || env.MURCOTT_WINDOW_ONBOARDING === '1' || firstRun.due)] }
  })
  guide.attach(window)
  firstRun.attach(window)
  // A link leaves for the system browser; the window itself never goes anywhere but its own page.
  window.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === 'murcott-first-run') return firstRun.answerWindowOpen({ url, frameName }, window)
    if (url !== 'about:blank') void desk.calls.openExternal(url)
    return { action: 'deny' }
  })
  window.webContents.on('did-create-window', stage => firstRun.layStage(stage, window))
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
  try { await window.loadURL(`${origin}/local-index.html#t=${token}`) } catch (error) {
    firstRun.pageFailed()
    if (!packed && !firstRun.due) throw error
    if (window.isDestroyed()) return // closed while it loaded
    await say('page', error)
  }
}

// Not a top-level await: Electron holds `ready` back until this module has finished loading.
if (first) void app.whenReady().then(open)
