// Says which files below a worktree changed, in batches. What git does inside .git is not a file change.
import { watch } from 'node:fs'
import { lstat } from 'node:fs/promises'
import path from 'node:path'
import { SAVE_PREFIX } from './write.mjs'

const MOST = 5000 // past this the page rereads everything anyway
const insideGit = /(^|\/)\.git(\/|$)/
// A folder being copied is a draft with files in it.
const ourDraft = name => name.split(path.sep).some(part => part.startsWith(SAVE_PREFIX))

export function watchTree(root, { delay = 100, onEvents, onError }) {
  let changed = new Map(), overflow = false, timer = null, stopped = false, delivered = Promise.resolve()

  async function describe([relative, replaced]) {
    const absolutePath = path.join(root, relative)
    try {
      const info = await lstat(absolutePath)
      return { kind: replaced ? 'create' : 'update', absolutePath, isDirectory: info.isDirectory() }
    } catch { return { kind: 'delete', absolutePath } }
  }
  async function flush(batch, all) {
    const events = all ? [{ kind: 'overflow', absolutePath: root }] : []
    const rows = all ? [] : [...batch]
    for (let at = 0; at < rows.length && !stopped; at += 64) {
      events.push(...await Promise.all(rows.slice(at, at + 64).map(describe)))
    }
    if (!stopped) onEvents(events)
  }
  // The first change sets the time; later ones join it, so constant writing cannot hold a batch back.
  function schedule() {
    timer ??= setTimeout(() => {
      const batch = changed, all = overflow
      timer = null; changed = new Map(); overflow = false
      delivered = delivered.then(() => flush(batch, all))
    }, delay)
  }
  const watcher = watch(root, { recursive: true }, (type, name) => {
    if (stopped) return
    if (name === null) overflow = true
    else {
      if (insideGit.test(name) || ourDraft(name)) return
      changed.set(name, type === 'rename' || changed.get(name) === true)
      if (changed.size > MOST) overflow = true
      if (overflow) changed.clear()
    }
    schedule()
  })
  function stop() {
    if (stopped) return
    stopped = true
    clearTimeout(timer)
    watcher.close()
  }
  watcher.on('error', error => {
    if (stopped) return
    stop()
    onError(error)
  })
  return stop
}
