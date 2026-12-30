import { execFile } from 'node:child_process'
import { access, open, readFile, rename, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'

const execute = promisify(execFile)
const mime = new Map([['.mp3', 'audio/mpeg'], ['.wav', 'audio/wav'], ['.m4a', 'audio/mp4'], ['.ogg', 'audio/ogg']])
const maxAudio = 5 * 1024 * 1024

// Read only a file selected in the native panel. The page can never supply a filename.
async function chooseSound(dialog, owner, target) {
  const result = await dialog.showOpenDialog(owner, {
    properties: ['openFile'], filters: [{ name: 'Audio', extensions: [...mime.keys()].map(ext => ext.slice(1)) }]
  })
  if (result.canceled || !result.filePaths[0]) return null
  const file = result.filePaths[0]
  const type = mime.get(path.extname(file).toLowerCase())
  if (!type) throw Error('Unsupported audio file.')
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  try {
    const stat = await handle.stat()
    if (!stat.isFile() || !stat.size || stat.size > maxAudio) throw Error('Choose an audio file up to 5 MB.')
    const data = Buffer.alloc(stat.size)
    const { bytesRead } = await handle.read(data)
    if (bytesRead !== stat.size) throw Error('The audio file changed.')
    const url = 'data:' + type + ';base64,' + data.toString('base64')
    await writeFile(target + '.tmp', url, { mode: 0o600 })
    await rename(target + '.tmp', target)
    return path.basename(file)
  } finally {
    await handle.close()
  }
}

async function github(checkSignIn) {
  const paths = [process.env.PATH, ...(process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'] : [])]
  for (const dir of paths.filter(Boolean).join(path.delimiter).split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue
    const file = path.join(dir, process.platform === 'win32' ? 'gh.exe' : 'gh')
    if (!await access(file, constants.X_OK).then(() => true, () => false)) continue
    if (!checkSignIn) return 'installed'
    try {
      await execute(file, ['auth', 'status', '--hostname', 'github.com'], {
        timeout: 10000, windowsHide: true, env: { ...process.env, GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' }
      })
      return 'connected'
    } catch {
      // A network failure and a signed-out CLI can both return a nonzero exit code.
      return 'unconfirmed'
    }
  }
  return 'missing'
}

export function createWindowGuide({ window, hidden, stateDir, languages, electron }) {
  const { systemPreferences, shell, dialog, desktopCapturer, screen } = electron
  const customSound = path.join(stateDir, 'notification-audio')
  const mac = process.platform === 'darwin'
  const foreground = () => {
    const owner = window()
    return !hidden && owner && !owner.isDestroyed() && owner.isVisible() && owner.isFocused() && !owner.isMinimized()
  }
  const frames = []
  let timer = null, generation = 0, failed = false, confirming = false
  const status = () => ({ recording: timer !== null, count: frames.length, failed })
  function announce() {
    const owner = window()
    if (owner && !owner.isDestroyed()) owner.webContents.send('murcott-window:activity', status())
    return status()
  }
  function permissions() {
    let accessibility = 'unknown', screenAccess = 'unknown'
    if (mac) {
      try { accessibility = systemPreferences.isTrustedAccessibilityClient(false) ? 'granted' : 'pending' } catch {}
      try { screenAccess = systemPreferences.getMediaAccessStatus('screen') } catch {}
    }
    return { mac, accessibility, screen: screenAccess, activity: status() }
  }
  function stop(clear = false) {
    generation++
    clearTimeout(timer)
    timer = null
    if (clear) { frames.length = 0; failed = false }
    return announce()
  }
  // Capture only while the indicator is on the foreground window. A late response cannot restart a stopped session.
  function schedule(id) {
    timer = setTimeout(async () => {
      if (generation !== id) return
      if (!foreground() || permissions().screen !== 'granted') return stop()
      try {
        const display = String(screen.getDisplayMatching(window().getBounds()).id)
        const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 960, height: 600 } })
        if (generation !== id) return
        if (!foreground()) return stop()
        const image = sources.find(source => source.display_id === display)?.thumbnail
        if (!image || image.isEmpty()) throw Error('No frame')
        frames.push({ at: Date.now(), image: 'data:image/jpeg;base64,' + image.toJPEG(75).toString('base64') })
        if (frames.length > 12) frames.shift()
        schedule(id)
        announce()
      } catch {
        if (generation === id) { failed = true; stop() }
      }
    }, 15000)
  }
  async function activity(action) {
    if (action === 'stop' || action === 'clear') return stop(action === 'clear')
    if (!foreground()) throw Error('The Murcott window must be in front.')
    if (action === 'review') {
      if (timer !== null) stop()
      return { ...status(), frames: frames.slice().reverse() }
    }
    if (action !== 'start' || !mac || permissions().screen !== 'granted') throw Error('Screen recording permission is required.')
    if (timer !== null || confirming) return status()
    const id = ++generation
    confirming = true
    try {
      const zh = /^zh/i.test(languages[0] ?? '')
      const { response } = await dialog.showMessageBox(window(), {
        type: 'question', defaultId: 0, cancelId: 0,
        buttons: zh ? ['取消', '開始記錄'] : ['Cancel', 'Start recording'],
        message: zh ? '記錄 Murcott 所在的整個螢幕？' : 'Record the entire display containing Murcott?',
        detail: zh
          ? '可能包含其他視窗的私人資料。每 15 秒擷取一張，只保留最近 12 張於記憶體。切換應用即停止，關閉視窗即清除。'
          : 'Other windows may contain private information. The last 12 images stay in memory, one every 15 seconds. Switching apps stops recording. Closing the window clears the images.'
      })
      if (response !== 1 || id !== generation || !foreground() || permissions().screen !== 'granted') return status()
      failed = false
      schedule(id)
      return announce()
    } finally { confirming = false }
  }
  return {
    calls: {
      guidePermissions: permissions,
      async guideOpenPermission(kind) {
        if (!mac || !foreground()) return false
        const pane = kind === 'screen' ? 'Privacy_ScreenCapture' : kind === 'accessibility' ? 'Privacy_Accessibility' : null
        if (!pane) return false
        await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?' + pane)
        return true
      },
      guideGitHub: check => github(check === true && foreground()),
      guidePickSound: () => foreground() ? chooseSound(dialog, window(), customSound) : null,
      guideCustomSound: () => readFile(customSound, 'utf8').catch(() => null),
      guideActivity: activity
    },
    attach(owner) {
      const pause = () => { if (timer !== null) stop() }
      owner.on('blur', pause)
      owner.on('hide', pause)
      owner.on('minimize', pause)
      owner.webContents.on('did-start-navigation', (_event, _url, inPlace, main) => {
        if (main && !inPlace) stop(true)
      })
      owner.webContents.on('render-process-gone', () => stop(true))
      owner.once('closed', () => stop(true))
    }
  }
}
