// What the page cannot do by itself and the window does for it: open a link in the system browser, show
// a notification, put a number on the Dock icon, keep the computer awake. The page reaches these through
// preload.cjs; the pieces of Electron come in from outside, so the tests need none.
const KEPT = 256 // notifications stay clickable in the system's list; this many are remembered

export function createDesk({ electron, window, origin, hidden = false, note = () => {}, displayMs = 2500 }) {
  const { Notification, shell, app, powerSaveBlocker } = electron
  const shown = new Map() // id -> notification
  let unnamed = 0, last = null, awake = null

  const present = () => { const w = window(); return w && !w.isDestroyed() ? w : null }
  function forget(id, banner) {
    if (shown.get(id) === banner) shown.delete(id)
  }
  function close(id) {
    const banner = shown.get(id)
    if (!banner) return false
    shown.delete(id)
    banner.close()
    return true
  }
  function comeBack() {
    const w = present()
    if (!w || hidden) return w
    if (w.isMinimized()) w.restore()
    w.show()
    app.focus?.({ steal: true })
    w.focus()
    return w
  }

  const calls = {
    async openExternal(address) {
      let url
      try { url = new URL(address) } catch { return { ok: false, reason: 'not an address' } }
      // Other kinds would start programs of their own choosing. The page's own address is not a place to go.
      if (!['http:', 'https:'].includes(url.protocol)) return { ok: false, reason: 'only http and https are opened' }
      if (url.origin === origin()) return { ok: false, reason: 'this is Murcott itself' }
      let result = { ok: true }
      try { await shell.openExternal(url.href, { activate: !hidden }) } catch (error) { result = { ok: false, reason: String(error?.message ?? error) } }
      note({ call: 'openExternal', host: url.host, ...result })
      return result
    },
    async inFront() {
      const w = present()
      return Boolean(w && w.isVisible() && w.isFocused())
    },
    // Answers when macOS has shown it, or said why not.
    async notify({ id, title, body, silent = false, target = null } = {}) {
      if (typeof title !== 'string' || !title || typeof body !== 'string') return { delivered: false, reason: 'invalid-request' }
      if (!Notification.isSupported()) return { delivered: false, reason: 'not-supported' }
      const key = typeof id === 'string' && id ? id : 'unnamed:' + ++unnamed
      close(key)
      const banner = new Notification({ title, body, silent: silent === true })
      shown.set(key, banner)
      if (shown.size > KEPT) close(shown.keys().next().value)
      banner.on('click', () => {
        forget(key, banner)
        const w = comeBack()
        note({ call: 'notification clicked' })
        if (w && target) w.webContents.send('murcott-window:notification-click', target)
      })
      const outcome = await new Promise(resolve => {
        const timer = setTimeout(() => resolve({ delivered: false, reason: 'not-displayed' }), displayMs)
        const settle = value => { clearTimeout(timer); resolve(value) }
        banner.once('show', () => settle({ delivered: true }))
        banner.once('failed', (_event, error) => {
          forget(key, banner)
          note({ call: 'notification failed', error: String(error ?? '') })
          settle({ delivered: false, reason: 'blocked-by-system' })
        })
        banner.on('close', () => { forget(key, banner); settle({ delivered: false, reason: 'not-displayed' }) })
        banner.show()
      })
      last = outcome.delivered ? 'delivered' : outcome.reason === 'blocked-by-system' ? 'blocked' : last
      note({ call: 'notify', ...outcome })
      return outcome
    },
    async dismiss(ids) {
      return (Array.isArray(ids) ? ids : []).filter(id => close(id)).length
    },
    // `last`: what became of the latest one, 'delivered' or 'blocked'. macOS has no other answer for a
    // program that is not signed.
    async support() {
      return { supported: Notification.isSupported(), last }
    },
    async openNotificationSettings() {
      await shell.openExternal('x-apple.systempreferences:com.apple.Notifications-Settings.extension')
    },
    async setBadge(count) {
      const text = Number.isInteger(count) && count > 0 ? (count > 99 ? '99+' : String(count)) : ''
      app.dock?.setBadge(text)
      note({ call: 'setBadge', text })
    },
    // The display may still turn off. Answers whether the computer is really held awake now.
    async keepAwake(on) {
      const held = awake !== null && powerSaveBlocker.isStarted(awake)
      if (on === true && !held) awake = powerSaveBlocker.start('prevent-app-suspension')
      if (on !== true && awake !== null) { powerSaveBlocker.stop(awake); awake = null }
      if ((on === true) !== held) note({ call: 'keepAwake', on: on === true })
      return awake !== null && powerSaveBlocker.isStarted(awake)
    }
  }
  return { calls, close() { if (awake !== null) powerSaveBlocker.stop(awake); awake = null } }
}
