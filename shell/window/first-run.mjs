// The see-through window the first run's opening plays in, over the whole display the page's window is on.
// The page asks for it by name with window.open and draws in it itself; it holds nothing of its own.
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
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
  // Over every ordinary window and under the Dock, which the cat comes up behind.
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
  owner.once('closed', ownerClosed)
  ownerContents.on('did-start-navigation', ownerNavigated)
  ownerContents.on('render-process-gone', ownerGone)
  stage.webContents.on('render-process-gone', stageGone)
  const timer = later(() => close('stage-timeout'), STAGE_LIFE_MS)
  stage.once('closed', () => {
    cancel(timer)
    owner.removeListener('closed', ownerClosed)
    ownerContents.removeListener('did-start-navigation', ownerNavigated)
    ownerContents.removeListener('render-process-gone', ownerGone)
    onClosed()
  })
  if (!hidden) stage.showInactive()
}

/** One decision for this launch; the stage and renderer can only release its hold. */
export function createFirstRun({ screen, file, hidden, env = process.env, window, note,
  setTimeout: later = setTimeout, clearTimeout: cancel = clearTimeout }) {
  const due = !existsSync(file) && (!hidden || env.MURCOTT_FIRST_RUN_STAGE === '1')
  let held = due, claimed = false, gone = false, timer = null, ceiling = null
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
      layStage(stage, owner, { screen, hidden, note, onClosed: () => release('stage-closed'),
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
