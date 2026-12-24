// Staging, unstaging and committing in one worktree. Nothing here reaches a remote, changes git's
// settings or skips a hook.
import { access } from 'node:fs/promises'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'
import { gitReason, mustGit } from './git.mjs'
import { pausedOperation } from './status.mjs'
import { writablePath } from './write.mjs'

const STAGE_TIMEOUT = 2 * 60_000
// Hooks may well run a test suite. The page itself stops waiting after ten minutes.
export const COMMIT_TIMEOUT = 5 * 60_000
const OUTPUT_KEPT = 256 * 1024

const busy = new Map()
/** One change of a worktree's index at a time; while a commit runs, others are told instead of made to wait. */
export async function alone(root, committing, run) {
  const before = busy.get(root)
  if (before?.committing) throw new RpcError('commit_running', 'A commit is still running in this workspace. Try again when it is done.')
  const turn = (before?.done ?? Promise.resolve()).then(run)
  const settled = { committing, done: turn.catch(() => {}) }
  busy.set(root, settled)
  try { return await turn } finally { if (busy.get(root) === settled) busy.delete(root) }
}

export function pathList(values) {
  if (!Array.isArray(values)) throw new RpcError('invalid_argument', 'Missing file paths')
  return values.map(writablePath)
}
// `:(literal)`: the names go in as they are, whatever they start with or contain.
const literal = files => files.map(file => `:(literal)${file}\0`).join('')
export async function change(git, root, args, files) {
  if (files.length) await mustGit(git, root, [...args, '--pathspec-from-file=-', '--pathspec-file-nul'], { input: literal(files), timeout: STAGE_TIMEOUT })
}

export async function stage(git, root, values) {
  const files = pathList(values)
  await alone(root, false, () => change(git, root, ['add'], files))
  return { ok: true }
}
export const unstageNow = (git, root, files) => change(git, root, ['reset', '--quiet'], files)
export async function unstage(git, root, values) {
  const files = pathList(values)
  await alone(root, false, () => unstageNow(git, root, files))
  return { ok: true }
}

/** Everything ('all') or everything git already knows ('tracked'), whatever part of the list the page has. */
export async function stageScope(git, root, scope) {
  if (scope !== 'all' && scope !== 'tracked') throw new RpcError('invalid_argument', 'Invalid scope')
  return alone(root, false, async () => {
    const list = async (...args) => (await mustGit(git, root, [...args, '--', '.'])).split('\0').filter(Boolean)
    const unresolved = new Set(await list('diff', '--name-only', '--relative', '-z', '--diff-filter=U'))
    if (!unresolved.size) await mustGit(git, root, ['add', scope === 'all' ? '--all' : '--update', '--', '.'], { timeout: STAGE_TIMEOUT })
    else {
      // `git add` would mark a conflict as resolved, so the files without one are named.
      const files = [...await list('diff', '--name-only', '--relative', '-z'),
        ...(scope === 'all' ? await list('ls-files', '-z', '--others', '--exclude-standard') : [])]
      await change(git, root, ['add'], [...new Set(files)].filter(file => !unresolved.has(file)))
    }
    return { stagedScope: scope }
  })
}

const isThere = (root, file) => access(path.resolve(root, file)).then(() => true, () => false)
/** Whether a change of this worktree is waiting or at work. */
export const isBusy = root => busy.has(root)

const failed = (error, errorCode) => ({ success: false, error, ...(errorCode ? { errorCode } : {}) })
const headOf = async (git, root) => {
  const answer = await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'])
  return answer.code === 0 ? answer.stdout.trim() : null
}
/** Whether HEAD is now the commit that was asked for: on top of `before`, with this message. */
async function landed(git, root, before, message) {
  const answer = await git(root, ['log', '-1', '--no-show-signature', '--format=%H%n%P%n%B', '--end-of-options', 'HEAD'])
  if (answer.code !== 0) return false
  const [id, parents, ...body] = answer.stdout.split('\n')
  if (id === before || !(before ? parents.split(' ').includes(before) : parents === '')) return false
  return body.join('\n').includes(message.trim().split('\n')[0].trim())
}

/** Commits what is staged, as the user would in a terminal: their name, their settings, their hooks. */
export async function commit(git, root, message, { timeout = COMMIT_TIMEOUT } = {}) {
  if (typeof message !== 'string') throw new RpcError('invalid_argument', 'Missing commit message')
  if (!message.trim()) return failed('Write a commit message first.')
  if (message.includes('\0')) return failed('The commit message contains a character git cannot store.')
  return alone(root, true, async () => {
    const paused = await git(root, ['rev-parse', '--git-path', 'rebase-apply/applying'])
    if (paused.code === 0 && await isThere(root, paused.stdout.replace(/\n$/, ''))) {
      return failed('Finish or abort the git am in progress before committing.', 'gitAmInProgress')
    }
    // A merge may end without a difference; anything else without one is an empty commit.
    if ((await git(root, ['diff', '--cached', '--quiet'])).code === 0 && await pausedOperation(git, root) !== 'merge') {
      return failed('Nothing is staged, so there is nothing to commit.')
    }
    const before = await headOf(git, root)
    const answer = await git.run(root, ['commit', '-F', '-'], { input: message, timeout, asUser: true, keep: OUTPUT_KEPT })
    if (answer.code === 0) return { success: true }
    // A hook that runs after the commit cannot undo it.
    if (await landed(git, root, before, message)) return { success: true }
    const output = answer.stderr.trim() ? answer.stderr : answer.stdout
    if (answer.stopped === 'timeout') {
      return failed(`The commit was stopped after ${spell(timeout)} without finishing, and nothing was committed. ` +
        'A hook may be stuck, or signing may be waiting for a password.' + (output.trim() ? '\n\n' + output : ''))
    }
    return failed(output.trim() ? output : gitReason(answer))
  })
}
const spell = ms => ms >= 120_000 ? Math.round(ms / 60_000) + ' minutes' : Math.max(1, Math.round(ms / 1000)) + ' seconds'
