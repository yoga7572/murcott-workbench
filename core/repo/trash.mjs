// Puts files into the Trash of the person at this computer, the way Finder does. Nothing is ever
// deleted for good here: what the Trash does not take stays where it is, and the reason is said.
import { spawn } from 'node:child_process'
import { access, constants, lstat } from 'node:fs/promises'
import { RpcError } from '../rpc/host.mjs'
import { isMissing } from './paths.mjs'

const AT_ONCE = 200, TIMEOUT = 5 * 60_000
const isThere = file => lstat(file).then(() => true, error => {
  if (isMissing(error)) return false
  return true
})

// Its own log lines carry the reason in the first pair of quotes after "Error Domain=… Code=…".
function reasonIn(text, file) {
  const line = text.split('\n').find(row => row.includes(`move ${file} to`)) ?? ''
  return /Error Domain=\S+ Code=-?\d+ "([^"]+)"/.exec(line)?.[1] ?? ''
}

function run(bin, files, timeout) {
  return new Promise((resolve, reject) => {
    // Every name is a full path, so none can be taken for an option.
    const child = spawn(bin, files, { stdio: ['ignore', 'ignore', 'pipe'], timeout })
    let text = ''
    child.stderr.on('data', chunk => { if (text.length < 1024 * 1024) text += chunk })
    child.on('error', reject)
    child.on('close', () => resolve(text))
  })
}

/** trash(files) → [{ file, reason }] for each full path that is still there afterwards. */
export function createTrash({ bin = '/usr/bin/trash', timeout = TIMEOUT } = {}) {
  return async function trash(files) {
    const left = []
    if (!files.length) return left
    await access(bin, constants.X_OK).catch(() => {
      throw new RpcError('trash_unavailable', 'This computer has no command for its Trash (macOS 15 or later has one), so nothing was deleted.')
    })
    for (let at = 0; at < files.length; at += AT_ONCE) {
      const some = files.slice(at, at + AT_ONCE)
      const said = await run(bin, some, timeout).catch(error => {
        throw new RpcError('trash_failed', `The Trash could not be reached (${error.code ?? 'unknown'}).`)
      })
      // Looked at on disk: the command's own word is not enough to call a file deleted.
      for (const file of some) if (await isThere(file)) left.push({ file, reason: reasonIn(said, file) })
    }
    return left
  }
}
export const notTrashed = (relative, reason) =>
  new RpcError('trash_failed', `${relative} could not be moved to the Trash${reason ? ': ' + reason : '.'}`)
