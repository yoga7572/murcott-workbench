// The see-through window the first run's opening plays in, over the whole display the page's window is on.
// The page asks for it by name with window.open and draws in it itself; it holds nothing of its own.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'

const STAGE = 'murcott-first-run'
const STAGE_LIFE_MS = 30_000
const HOLD_CEILING_MS = 30_000

/** The answer to the page's window.open: the overlay when it asks for that, nothing otherwise. */
export function answerWindowOpen({ frameName, url }, owner, { screen, hidden, env = process.env }) {
  const deny = { action: 'deny' }
  if (frameName !== STAGE || url !== 'about:blank') return deny
  // Another full-screen space cannot be drawn over; a hidden run plays in its own window unless it is asked to.
  if (owner.isFullScreen() || (hidden && env.MURCOTT_FIRST_RUN_STAGE !== '1')) return deny
  return {
    action: 'allow',
    overrideBrowserWindowOptions: {
      ...screen.getDisplayMatching(owner.getBounds()).bounds,
      show: false,
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      hasShadow: false,
      resizable: false,
      movable: false,
      focusable: false,
      skipTaskbar: true,
      fullscreenable: false,
      enableLargerThanScreen: true,
      roundedCorners: false,
      webPreferences: { backgroundThrottling: false, spellcheck: false }
    }
  }
}

export function layStage(stage, owner, { screen, hidden, note, onClosed = () => {},
  setTimeout: later = setTimeout, clearTimeout: cancel = clearTimeout }) {
  stage.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  stage.webContents.on('will-navigate', (event) => event.preventDefault())
  // Presses go through to what is under it; the cat still hears where the pointer is.
  stage.setIgnoreMouseEvents(true, { forward: true })
  // First wait for the page to be ready on this display.
  stage.setAlwaysOnTop(true, 'modal-panel')
  stage.setBounds(screen.getDisplayMatching(owner.getBounds()).bounds)
  const ownerContents = owner.webContents
  const close = why => {
    if (stage.isDestroyed()) return
    stage.destroy()
    if (why) note({ step: 'first-run', stage: 'closed', why })
  }
  const ownerClosed = () => close()
  const ownerNavigated = (event, _url, isInPlace, isMainFrame) => {
    if ((event?.isMainFrame ?? isMainFrame) && !(event?.isSameDocument ?? isInPlace)) {
      close('owner-navigated')
    }
  }
  const ownerGone = () => close('owner-gone')
  const stageGone = () => close('stage-gone')
  const stalled = () => close('stage-unresponsive')
  owner.once('closed', ownerClosed)
  ownerContents.on('did-start-navigation', ownerNavigated)
  ownerContents.on('render-process-gone', ownerGone)
  stage.webContents.on('render-process-gone', stageGone)
  stage.on('unresponsive', stalled)
  const timer = later(() => close('stage-timeout'), STAGE_LIFE_MS)
  stage.once('closed', () => {
    cancel(timer)
    stage.removeListener('unresponsive', stalled)
    owner.removeListener('closed', ownerClosed)
    ownerContents.removeListener('did-start-navigation', ownerNavigated)
    ownerContents.removeListener('render-process-gone', ownerGone)
    onClosed()
  })
  if (!hidden) stage.showInactive()
  return () => cancel(timer)
}

/** The main page owns the blank overlay. Only this process can supply a native window handle. */
function stageControls(stage, { screen, hidden, note, ready }) {
  let started = false, interactive = false, native = null
  const { bounds, workArea } = screen.getDisplayMatching(stage.getBounds())
  const dock = workArea ? Math.max(0, bounds.y + bounds.height - workArea.y - workArea.height - 2) : 0
  const close = () => {
    native?.close()
    native = null
  }
  stage.once('closed', close)
  return request => {
    if (stage.isDestroyed()) return
    if (request?.kind === 'start' && !started) {
      started = true
      let warp = false
      if (!hidden && process.platform === 'darwin') {
        stage.setAlwaysOnTop(true, 'pop-up-menu')
        try {
          native = createRequire(import.meta.url)('../../desktop/out/window/opening.node')
          warp = native.start(stage.getNativeWindowHandle(), request.grid, request.effects)
        } catch {
          close()
        }
      }
      note({ step: 'first-run', stage: 'opening', dock, warp })
      return { dock, warp }
    }
    if (!started) return
    if (request?.kind === 'ready' && !interactive) {
      interactive = true
      if (!hidden) {
        stage.setAlwaysOnTop(false)
        stage.setFocusable(true)
      }
      ready()
    } else if (request?.kind === 'pointer' && interactive && !hidden) {
      if (request.inside === true) stage.setIgnoreMouseEvents(false)
      else stage.setIgnoreMouseEvents(true, { forward: true })
    } else if (request?.kind === 'place' && native) {
      const f = request.frame
      if (!Array.isArray(f) || f.length !== 8 || !f.every(Number.isFinite)) return
      if (Math.abs(f[0]) > bounds.width || Math.abs(f[1]) > bounds.height ||
          f[2] < 0 || f[2] > bounds.width || f[3] < 0 || f[3] > bounds.height ||
          f[4] < 0 || f[4] > 26 || f[5] < 0 || f[5] > 1 ||
          f[6] < 0 || f[6] > bounds.width || f[7] < 0 || f[7] > 1) return
      native.place(...f)
    }
  }
}

/** One decision for this launch; the stage and renderer can only release its hold. */
export function createFirstRun({ screen, file, hidden, env = process.env, window, note,
  setTimeout: later = setTimeout, clearTimeout: cancel = clearTimeout }) {
  const due = !existsSync(file) && (!hidden || env.MURCOTT_FIRST_RUN_STAGE === '1')
  let held = due, claimed = false, gone = false, timer = null, ceiling = null
  let activeStage = null
  const clear = () => {
    if (timer !== null) cancel(timer)
    timer = null
  }
  const clearCeiling = () => {
    if (ceiling !== null) cancel(ceiling)
    ceiling = null
  }
  const release = reason => {
    if (!held || gone) return
    held = false
    clear()
    clearCeiling()
    const owner = window()
    if (!hidden && owner && !owner.isDestroyed()) {
      owner.show()
      note({ step: 'first-run', shown: reason })
    } else {
      note({ step: 'first-run', released: reason })
    }
  }
  const arm = (ms, reason) => {
    clear()
    if (held && !gone) timer = later(() => release(reason), ms)
  }
  const claim = () => {
    if (!due || claimed || gone || !held) {
      release('claim-false')
      return false
    }
    claimed = true
    try {
      mkdirSync(path.dirname(file), { recursive: true })
      writeFileSync(file, JSON.stringify({ version: 1, seenAt: new Date().toISOString() }) + '\n',
        { flag: 'wx', mode: 0o600 })
    } catch {
      note({ step: 'first-run', failed: 'could not write' })
      release('claim-false')
      return false
    }
    note({ step: 'first-run', claimed: true })
    arm(12_000, 'claim-timeout')
    return true
  }
  return {
    due,
    show: !hidden && !due,
    claim,
    stage: request => activeStage?.(request),
    cardShown: () => release('card-shown'),
    attach(owner) {
      if (held && !gone && ceiling === null) ceiling = later(() => release('ceiling'), HOLD_CEILING_MS)
      owner.once('closed', () => { gone = true; held = false; clear(); clearCeiling() })
      owner.webContents.on('did-finish-load', () => {
        if (!claimed) arm(15_000, 'load-timeout')
      })
      owner.webContents.on('did-fail-load', (_event, _code, _description, _url, isMainFrame) => {
        if (isMainFrame !== false) release('page-failed')
      })
      owner.webContents.on('render-process-gone', () => release('page-failed'))
    },
    pageFailed: () => release('page-failed'),
    answerWindowOpen: (request, owner) => answerWindowOpen(request, owner, { screen, hidden, env }),
    layStage(stage, owner) {
      const controls = stageControls(stage, { screen, hidden, note, ready() {
        if (activeStage !== controls) return
        // Both deadlines protect startup only. A reader may leave a healthy card open.
        clear()
        clearCeiling()
        stopStageTimer()
        note({ step: 'first-run', stage: 'interactive' })
      } })
      activeStage = controls
      const stopStageTimer = layStage(stage, owner, { screen, hidden, note, onClosed: () => {
        if (activeStage === controls) activeStage = null
        release('stage-closed')
      },
        setTimeout: later, clearTimeout: cancel })
    },
    toFront() {
      const owner = window()
      if (held || hidden || gone || !owner || owner.isDestroyed()) return
      if (owner.isMinimized()) owner.restore()
      owner.show()
      owner.focus()
    }
  }
}
