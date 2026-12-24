// Runs the system git. It never asks a question, never opens an editor and never fetches: an answer
// that would need any of those comes back as a failure instead of a window that hangs.
import { execFile, spawn } from 'node:child_process'
import path from 'node:path'
import { RpcError } from '../rpc/host.mjs'

export const READ_TIMEOUT = 15_000
// The page gives up on creating or deleting a workspace after ten minutes; git has to give up first.
export const WRITE_TIMEOUT = 9 * 60_000
const MAX_OUTPUT = 64 * 1024 * 1024

// Where the user keeps their git configuration is theirs to say. Everything else named GIT_* would
// point git at another repository or let it prompt, so it is not passed on.
const KEPT = new Set(['GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_CONFIG_NOSYSTEM', 'GIT_EXEC_PATH'])
const DROPPED = new Set(['SSH_ASKPASS', 'EDITOR', 'VISUAL', 'PAGER', 'LANGUAGE', 'MURCOTT_HOST_TOKEN',
  // The terminal the host was started from is no place to ask for a signing password.
  'GPG_TTY'])

export function gitEnvironment(from = process.env) {
  const env = {}
  for (const [name, value] of Object.entries(from)) {
    if (DROPPED.has(name) || (name.startsWith('GIT_') && !KEPT.has(name))) continue
    env[name] = value
  }
  // LC_ALL=C because refusals are recognised by their English wording.
  return { ...env, LC_ALL: 'C', GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', GIT_SEQUENCE_EDITOR: 'true',
    GIT_PAGER: 'cat', GIT_NO_LAZY_FETCH: '1' }
}

/**
 * git(cwd, args, options) → { code, stdout, stderr }. Throws only when git gave no answer.
 * `input` goes to its standard input; `encoding: 'buffer'` leaves stdout as bytes.
 * `git.run` is for what may take long or be cut short; see below.
 */
export function createGit({ bin = 'git', env = process.env } = {}) {
  const environment = gitEnvironment(env)
  const git = (cwd, args, { timeout = READ_TIMEOUT, signal, input, encoding = 'utf8', maxOutput = MAX_OUTPUT,
    ceiling } = {}) => new Promise((resolve, reject) => {
    const argv = ['-C', cwd, '--no-optional-locks', '-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false', ...args]
    const child = execFile(bin, argv, { env: { ...environment, ...below(ceiling) }, timeout, signal, maxBuffer: maxOutput, encoding },
      (error, stdout, errors) => {
        const stderr = errors.toString()
        if (!error) return resolve({ code: 0, stdout, stderr })
        if (typeof error.code === 'number') return resolve({ code: error.code, stdout, stderr })
        if (error.code === 'ENOENT') return reject(new RpcError('git_unavailable', 'Git was not found on this computer.'))
        if (signal?.aborted) return reject(new RpcError('cancelled', 'Cancelled'))
        if (error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          return reject(new RpcError('git_output_too_large', 'Git returned more output than Murcott can read.'))
        }
        if (error.killed) return reject(new RpcError('git_timeout', 'Git did not finish in time.'))
        reject(new RpcError('git_failed', 'Git stopped before it finished.'))
      })
    // Git may leave before it has read everything; its exit code says what happened.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input)
  })
  git.run = (cwd, args, options) => run(bin, cwd, args, options, options?.asUser
    // Hooks see the user's own language and none of our switches.
    ? { ...environment, LC_ALL: env.LC_ALL, LANGUAGE: env.LANGUAGE }
    // Upper and lower case of any script are only the same letter in a UTF-8 locale.
    : { ...environment, LC_ALL: process.platform === 'darwin' ? 'en_US.UTF-8' : 'C.UTF-8' })
  return git
}
const below = ceiling => ceiling ? { GIT_CEILING_DIRECTORIES: ceiling } : {}

/** The same git, which looks for a repository in `root` (a path without links) and nowhere above it. */
export function gitWithin(git, root) {
  const ceiling = path.dirname(root)
  const bound = (cwd, args, options) => git(cwd, args, { ...options, ceiling })
  bound.run = (cwd, args, options) => git.run(cwd, args, { ...options, ceiling })
  return bound
}

/**
 * Runs git together with whatever it starts, and ends all of it when time is up: a stuck hook is a
 * child of git and would outlive it. → { code, stdout, stderr, stopped }, where `stopped` is
 * 'timeout' or, once `onData(bytes)` has returned false, 'enough'. Only the last `keep` bytes of each output are kept.
 */
function run(bin, cwd, args, { input, timeout = READ_TIMEOUT, signal, onData, asUser = false, keep = 1024 * 1024, ceiling } = {}, env) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new RpcError('cancelled', 'Cancelled'))
    const child = spawn(bin, ['-C', cwd, ...(asUser ? [] : ['--no-optional-locks', '-c', 'core.quotePath=false', '-c', 'core.fsmonitor=false']), ...args],
      { env: { ...env, ...below(ceiling) }, detached: true, stdio: ['pipe', 'pipe', 'pipe'] })
    let stopped, code, over = false, killer, late
    const kill = name => { try { process.kill(-child.pid, name); return true } catch { return false } }
    function stop(why) {
      if (stopped || over) return
      stopped = why
      // Asked first, git takes its lock file away. What does not listen is ended two seconds later.
      if (kill('SIGTERM')) killer = setTimeout(() => { kill('SIGKILL'); setTimeout(finish, 200) }, 2000)
    }
    const abort = () => stop('cancelled'), timer = setTimeout(() => stop('timeout'), timeout)
    signal?.addEventListener('abort', abort, { once: true })
    const kept = () => {
      let text = Buffer.alloc(0), cut = false
      return { add(chunk) {
        text = Buffer.concat([text, chunk])
        if (text.length > 2 * keep) { text = text.subarray(-keep); cut = true }
      }, read: () => (cut || text.length > keep ? '[…]\n' : '') + text.subarray(-keep).toString('utf8') }
    }
    const out = kept(), errors = kept()
    function finish() {
      if (over) return
      over = true
      clearTimeout(timer); clearTimeout(late)
      signal?.removeEventListener('abort', abort)
      child.stdout.destroy(); child.stderr.destroy()
      if (stopped === 'cancelled') return reject(new RpcError('cancelled', 'Cancelled'))
      resolve({ code, stdout: out.read(), stderr: errors.read(), ...(stopped ? { stopped } : {}) })
    }
    child.stdout.on('data', chunk => {
      if (!onData) out.add(chunk)
      else if (!stopped && onData(chunk) === false) stop('enough')
    })
    child.stderr.on('data', chunk => errors.add(chunk))
    child.stdin.on('error', () => {})
    child.stdin.end(input)
    child.on('error', error => {
      if (over) return
      over = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', abort)
      reject(error.code === 'ENOENT' ? new RpcError('git_unavailable', 'Git was not found on this computer.')
        : new RpcError('git_failed', 'Git could not be started.'))
    })
    child.on('exit', value => {
      code = value
      // Something a hook left running may hold the output open; its git is done all the same.
      if (!stopped) late = setTimeout(finish, 1000)
    })
    // The rest of a stopped group may still be there, holding nothing; it is ended by `killer`.
    child.on('close', () => { if (stopped && !kill(0)) clearTimeout(killer); finish() })
  })
}

/** Git's own reason in one or a few lines, without hints and progress. */
export function gitReason({ code, stderr }) {
  const lines = stderr.split('\n').map(line => line.trim()).filter(Boolean)
  const first = lines.findIndex(line => /^(fatal|error): /.test(line))
  const reason = (first < 0 ? lines : lines.slice(first)).filter(line => !line.startsWith('hint:'))
    .join('\n').replace(/^(fatal|error): /, '')
  return (reason || 'Git failed with exit code ' + code).slice(0, 1000)
}

export async function mustGit(git, cwd, args, options) {
  const answer = await git(cwd, args, options)
  if (answer.code !== 0) throw new RpcError('git_failed', gitReason(answer))
  return answer.stdout
}
