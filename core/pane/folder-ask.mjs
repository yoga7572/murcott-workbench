import { realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { posix } from 'node:path'

// The caller can resolve the home directory once. Never stat or enumerate the
// candidate directory just to decide whether a hint might help.
export function isProtectedFolder(cwd, home, realHome = home) {
  const pathKey = path => typeof path === 'string' && posix.isAbsolute(path) &&
    posix.normalize(path).replace(/\/+$/, '').normalize('NFC').toLowerCase()
  const path = pathKey(cwd)
  if (!path) return false
  if (path.startsWith('/volumes/')) return true
  return [home, realHome].some(value => {
    const root = pathKey(value)
    return root && ['desktop', 'documents', 'downloads', 'library/mobile documents'].some(name => {
      const dir = root + '/' + name
      return path === dir || path.startsWith(dir + '/')
    })
  })
}

const introducer = code => {
  if (code === 0x9b) return 'csi'
  if (code === 0x9d) return 'osc'
  if ([0x90, 0x98, 0x9e, 0x9f].includes(code)) return 'string'
  return undefined
}

// Scan decoded text, retaining only a parser state between chunks, never an
// OSC title, command or other payload. UTF-8 decoding belongs to the stream.
export function scanVisible(text, state = 'ground') {
  let visible = false
  for (const char of text) {
    const code = char.codePointAt(0)
    if (code === 0x18 || code === 0x1a || code === 0x9c) { state = 'ground'; continue }
    if (state === 'osc' || state === 'string') {
      if (code === 0x1b) state = 'esc'
      else if (code === 7 && state === 'osc') state = 'ground'
      continue
    }
    if (code === 0x1b) { state = 'esc'; continue }
    if (code < 0x20 || code === 0x7f) continue
    if (code >= 0x80 && code <= 0x9f) { state = introducer(code) ?? state; continue }
    if (state === 'esc') {
      const next = introducer(code + 0x40)
      if (next) state = next
      else if (code >= 0x20 && code <= 0x2f) state = 'esc-intermediate'
      else state = 'ground'
    } else if (state === 'esc-intermediate') {
      if (code >= 0x30 && code <= 0x7e) state = 'ground'
    } else if (state === 'csi') {
      if (code >= 0x40 && code <= 0x7e) state = 'ground'
    } else if (!/[\p{White_Space}\p{Default_Ignorable_Code_Point}]/u.test(char)) {
      visible = true
    }
  }
  return { visible, state }
}

// Only this book's successful launches earn a deadline. Nothing here is saved
// with a pane or inferred from its cwd after the host restarts.
export function createFolderAsks({ clock = Date.now, platform = process.platform, home = homedir(),
  resolveHome = realpathSync.native, setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let realHome = home
  if (platform === 'darwin') {
    try { realHome = resolveHome(home) } catch { /* Keep the lexical home. */ }
  }
  const pending = new Map()
  function finish(handle, seen) {
    const record = pending.get(handle)
    if (!record) return
    pending.delete(handle)
    for (const end of record.views) end(seen)
  }
  return {
    opened(handle, cwd) {
      finish(handle, false)
      if (platform === 'darwin' && isProtectedFolder(cwd, home, realHome)) {
        pending.set(handle, { due: clock() + 5000, views: new Set() })
      }
    },
    ended: handle => finish(handle, false),
    close() { for (const handle of pending.keys()) finish(handle, false) },
    watch(handle, show, repaint) {
      const record = pending.get(handle)
      if (!record) return
      let timer = null, shown = false
      const stop = () => {
        record.views.delete(end)
        if (timer !== null) clearTimer(timer)
        timer = null
      }
      const end = seen => { stop(); if (seen && shown) repaint() }
      record.views.add(end)
      const draw = () => {
        timer = null
        if (!record.views.has(end)) return
        shown = true
        show()
      }
      return {
        // Register the data reader first: a late subscriber may get a
        // synchronous initial repaint that already contains a shell prompt.
        arm() {
          if (!record.views.has(end)) return
          const delay = record.due - clock()
          if (delay <= 0) draw()
          else { timer = setTimer(draw, delay); timer?.unref?.() }
        },
        get waiting() { return record.views.has(end) },
        get showing() { return shown && record.views.has(end) },
        visible() { if (record.views.has(end)) finish(handle, true) },
        stop
      }
    }
  }
}
