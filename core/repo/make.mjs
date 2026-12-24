// Projects that are not on this computer yet: a new empty one, and one copied from a remote.
import { lstat, mkdir, readdir, rename, rm, rmdir } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { WRITE_TIMEOUT, gitReason } from './git.mjs'
import { createFailure } from './lib/repo-lib.generated.mjs'

const failure = createFailure.repoCreateFailure
const info = file => lstat(file).catch(error => { if (error.code === 'ENOENT') return null; throw error })
/** Credentials in an address must not reach a message or a log. */
const clean = text => text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s'"/]*@/gi, '$1')

/** → { root } or the page's own { error, errorCode, … }. Nothing that was there before is changed. */
export async function createProject(git, { parentPath, name, kind }) {
  name = String(name ?? '').trim(); parentPath = String(parentPath ?? '').trim()
  if (!name) return failure('nameEmpty')
  if (/[\\/\0]/.test(name) || name === '.' || name === '..') return failure('nameInvalid')
  if (!parentPath) return failure('parentRequired')
  if (!path.isAbsolute(parentPath)) return failure('parentNotAbsolute')
  const root = path.join(parentPath, name)
  let made = false
  try {
    await mkdir(parentPath, { recursive: true })
    const found = await info(root)
    if (found && !found.isDirectory()) return failure('targetNotFolder', { name })
    if (found && (await readdir(root)).length) return failure('targetNotEmpty', { name })
    if (!found) { await mkdir(root); made = true }
  } catch (error) { return failure('prepareDirectoryFailed', { detail: error.message }) }
  if (kind === 'folder') return { root }
  // The folder was empty, so all there is in it now is what git put there.
  const undo = async () => { await rm(path.join(root, '.git'), { recursive: true, force: true }); if (made) await rmdir(root).catch(() => {}) }
  const init = await git.run(root, ['init', '-q'], { asUser: true })
  if (init.code !== 0) { await undo(); return failure('gitInitFailed', { detail: gitReason(init) }) }
  // Without a first commit there is nothing a workspace could start from.
  const first = await git.run(root, ['commit', '-q', '--allow-empty', '-m', 'Initial commit'], { asUser: true, timeout: 45_000 })
  if (first.code === 0) return { root }
  await undo()
  return /tell me who you are|user\.name|user\.email|empty ident/i.test(first.stderr) ? failure('gitIdentityMissing')
    : failure('initialCommitFailed', { detail: gitReason(first) })
}

/** Where a clone goes. The address is given to git as it is; one that names a program to run is refused. */
export function cloneTarget({ url, destination, folderName } = {}) {
  url = typeof url === 'string' ? url.trim() : ''
  const bad = message => { throw new RpcError('invalid_argument', message) }
  if (!url || url.startsWith('-') || /[\0\n\r]/.test(url)) bad('Enter the address of a repository.')
  if (/^[a-z0-9+.-]*::/i.test(url)) bad('Murcott does not clone through a helper program named in the address.')
  if (typeof destination !== 'string' || !path.isAbsolute(destination.trim())) bad('Clone destination must be an absolute path')
  const name = (typeof folderName === 'string' && folderName.trim()) || url.replace(/\/+$/, '').replace(/\.git$/, '').split(/[/:]/).at(-1)
  if (!name || name === '.' || name === '..' || /[/\\\0]/.test(name)) bad('Invalid clone folder name')
  return { url, folderName: name, root: path.join(destination.trim(), name) }
}
const filled = async root => { const found = await info(root); return Boolean(found && (!found.isDirectory() || (await readdir(root)).length)) }
export async function checkTarget(args) {
  const { folderName, root } = cloneTarget(args)
  if (!await filled(root)) return { status: 'free', folderName, ...(await info(root) ? { existingDirectory: true } : {}) }
  let suggestedFolderName = null
  for (let n = 2; n <= 20 && !suggestedFolderName; n++) if (!await info(root + '-' + n)) suggestedFolderName = folderName + '-' + n
  return { status: 'taken', folderName, reason: 'not-empty', suggestedFolderName }
}
/** → the folder. It appears there only once the clone is whole; one that fails leaves nothing behind. */
export async function cloneInto(git, args, { signal } = {}) {
  const { url, folderName, root } = cloneTarget(args), parent = path.dirname(root)
  const taken = () => new RpcError('target_not_empty', `"${folderName}" already exists in this location and is not empty.`)
  if (await filled(root)) throw taken()
  await mkdir(parent, { recursive: true })
  const staged = path.join(parent, `.${folderName}.cloning-${randomUUID().slice(0, 8)}`)
  try {
    const answer = await git.run(parent, ['-c', 'protocol.ext.allow=never', 'clone', '--end-of-options', url, staged], { asUser: true, timeout: WRITE_TIMEOUT, signal })
    if (answer.stopped) throw new RpcError('git_timeout', 'The clone was stopped because it did not finish in nine minutes.')
    if (answer.code !== 0) throw new RpcError('clone_failed', 'Clone failed: ' + clean(gitReason(answer)))
    // An empty folder is replaced; anything that came in the meantime makes this fail.
    await rename(staged, root).catch(() => { throw taken() })
  } finally { await rm(staged, { recursive: true, force: true }) }
  return root
}
