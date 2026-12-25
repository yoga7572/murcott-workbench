// Read per-worktree metadata through Git's actual admin directory (also when .git is a file).
import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join, isAbsolute } from 'node:path'
import { mustGit } from './git.mjs'

export async function adminDir(git, root, options) {
  const directory = (await mustGit(git, root, ['rev-parse', '--absolute-git-dir'], options)).replace(/\n$/, '')
  if (!isAbsolute(directory)) throw Error('Invalid repository metadata directory')
  return directory
}
export async function smallFile(dir, file) {
  let handle
  try {
    handle = await open(join(dir, file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const s = await handle.stat()
    if (!s.isFile() || s.size > 8192) return null
    const buf = Buffer.alloc(8193)
    const { bytesRead } = await handle.read(buf)
    return bytesRead > 8192 ? null : buf.toString('utf8', 0, bytesRead).trim()
  } catch { return null } finally { await handle?.close() }
}
export async function rebaseDir(dir) {
  for (const name of ['rebase-merge', 'rebase-apply']) {
    try {
      const s = await lstat(join(dir, name), { bigint: true })
      return s.isDirectory() ? { name, s } : null
    } catch (e) { if (e.code !== 'ENOENT') return null }
  }
  return null
}
const weak = s => s.birthtimeNs <= 0n && s.ctimeNs % 1000000000n === 0n && s.mtimeNs % 1000000000n === 0n
const marker = (key, s) => s.isFile() && !weak(s) ? [key, s.dev, s.ino, s.birthtimeNs, s.ctimeNs, s.mtimeNs].join(':') : null
export async function runIdentity(dir, op) {
  if (op === 'rebase') {
    const d = await rebaseDir(dir)
    if (!d) return null
    const { name, s } = d
    if (s.birthtimeNs > 0n) return [name, s.dev, s.ino, s.birthtimeNs].join(':')
    const start = await lstat(join(dir, name, 'head-name'), { bigint: true }).catch(() => null)
    if (!start || !marker('head-name', start) || (await rebaseDir(dir))?.s.ino !== s.ino) return null
    return [name, s.ino, marker('head-name', start)].join(':')
  }
  const name = { merge: 'MERGE_HEAD', 'cherry-pick': 'CHERRY_PICK_HEAD', revert: 'REVERT_HEAD' }[op]
  if (!name) return null
  try { return marker(name, await lstat(join(dir, name), { bigint: true })) }
  catch (e) { if (op === 'merge' || e.code !== 'ENOENT') return null }
  return lstat(join(dir, 'sequencer/head'), { bigint: true }).then(s => marker('sequencer/head', s), () => null)
}
export async function indexObservation(dir) {
  let h
  try {
    h = await open(join(dir, 'index'), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const at = await h.stat()
    if (!at.isFile() || at.size > 64 * 1024 * 1024) return null
    const buf = Buffer.alloc(65536), digest = createHash('sha256')
    for (let offset = 0; offset < at.size;) {
      const { bytesRead } = await h.read(buf, 0, Math.min(buf.length, at.size - offset), offset)
      if (!bytesRead) return null
      digest.update(buf.subarray(0, bytesRead)); offset += bytesRead
    }
    return digest.digest('hex')
  } catch { return null } finally { await h?.close() }
}
