// Which coding CLIs the person has, and how they are started: by name, in the person's own shell, so
// that a function or an alias of theirs runs just as when they type it. The window is started without a
// login, so nothing of its own environment says either.
import { spawn } from 'node:child_process'
import { constants, realpathSync } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { basename, delimiter, isAbsolute, join } from 'node:path'
import { after as wait } from '../after.mjs'

// The dispatch path still only supports Claude; the native room path also has
// a Codex-specific foreground/rollout observer.
const KNOWN = ['claude']
const INTERACTIVE = ['claude', 'codex']
const MARK = '__murcott_answer__'
const LIMIT = 1024 * 1024
const shellOf = env => env.SHELL || '/bin/zsh'
// These do not read the lines below. Their CLIs are started by path, as found in the shell's PATH.
const FOREIGN = new Set(['fish', 'csh', 'tcsh', 'nu', 'xonsh', 'elvish', 'pwsh'])

// What `words` prints between two marks, asked in a shell like the one a terminal of theirs runs. Startup
// files may print anything around it. Rejects when the shell does not get that far.
function ask(words, { env = process.env, timeoutMs = 10_000, after = wait } = {}) {
  // What is ours (the window's token among it) is none of the startup files' business.
  const theirs = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('MURCOTT_')))
  const silent = why => Object.assign(Error(why), { code: 'shell_silent' })
  return new Promise((resolve, reject) => {
    let text = '', settled = false
    // A session of its own: an interactive shell must not reach for the terminal the host was started from,
    // and what it started ends with it when time is up.
    const child = spawn(shellOf(env), ['-ilc', words], { env: theirs, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const finish = (error, value, stop) => {
      if (settled) return
      settled = true
      cancel()
      if (stop && child.pid) try { process.kill(-child.pid, 'SIGKILL') } catch {}
      child.stdout.destroy()
      child.unref()
      error ? reject(error) : resolve(value)
    }
    const cancel = after(timeoutMs, () => finish(silent(`Your shell did not finish starting within ${Math.ceil(timeoutMs / 1000)} seconds.`), null, true))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      text += chunk
      const from = text.indexOf(MARK) + MARK.length, to = text.indexOf(MARK, from)
      if (from >= MARK.length && to >= 0) finish(null, text.slice(from, to))
      else if (text.length > LIMIT) finish(silent('Your shell printed too much while it started.'), null, true)
    })
    child.on('error', () => finish(silent('Your shell could not be started.')))
    child.on('close', () => finish(silent('Your shell ended while it was starting.')))
  })
}
const say = value => `printf '\\n%s%s%s\\n' ${MARK} "${value}" ${MARK}`
// The PATH a terminal of theirs has.
export const pathOf = (options = {}) => ask(say('$PATH'), options)

// Resolve aliases in the person's shell. Neither an alias definition nor the
// card is logged or substituted into the shell program.
export async function boardCommand(agent, directory, text, env) {
  const shell = shellOf(env)
  if (!isAbsolute(shell) || FOREIGN.has(basename(shell))) throw Error('Choose a compatible login shell.')
  if (agent !== 'claude' && agent !== 'codex') throw Error('Unknown agent.')
  const original = realpathSync(shell)
  const available = await ask(`if command -v ${agent} >/dev/null 2>&1; then ${say('found')}; else ${say('missing')}; fi`, {env})
  if (available !== 'found') throw Error(agent + ' is unavailable in your login shell.')
  const start = `cd -- "$1" || exit 1\nshift\n${agent} -- "$@"`
  return {executable: shell + ' · ' + agent, check: () => realpathSync(shell) === original,
    argv: [shell, '-ilc', start, 'murcott-board', directory, text]}
}

async function lookup(name, path) {
  for (const dir of path.split(delimiter)) {
    if (!isAbsolute(dir)) continue
    const file = join(dir, name)
    try {
      await access(file, constants.X_OK)
      // Not resolved: an update moves the link, and the next launch should follow it.
      if ((await stat(file)).isFile()) return file
    } catch { /* not here */ }
  }
  return null
}

// A dispatch launches a binary directly. Do not substitute an alias or a shell function.
export async function findPrograms(options = {}) {
  const path = await pathOf(options)
  const found = await Promise.all(KNOWN.map(async name => [name, await lookup(name, path)]))
  return { path, programs: Object.fromEntries(found.filter(([, file]) => file)) }
}

// Agent id -> how it is started: { shell } by its name there, or the full path of its executable.
export async function findAgents(options = {}) {
  const shell = shellOf(options.env ?? process.env)
  if (FOREIGN.has(basename(shell))) {
    const path = await pathOf(options)
    return Object.fromEntries((await Promise.all(INTERACTIVE.map(async name => [name, await lookup(name,path)]))).filter(([,file])=>file))
  }
  // `command -v` names a function or an alias too.
  const names = await ask(`__murcott_has=; for __murcott_n in ${INTERACTIVE.join(' ')}; do ` +
    `if command -v "$__murcott_n" >/dev/null 2>&1; then __murcott_has="$__murcott_has $__murcott_n"; fi; done; ${say('$__murcott_has')}`, options)
  return Object.fromEntries(names.split(' ').filter(name => INTERACTIVE.includes(name)).map(name => [name, { shell }]))
}

// The line the shell runs; `name` is one of KNOWN. Its arguments are the conversation to go on with, or
// an empty one, and then the CLI's own; none of them is ever part of the line.
//
// - Without job control (set +m) everything stays in the terminal's one process group. There is no prompt
//   here to come back to, so a Ctrl-Z has to do nothing: with job control zsh would leave the line, and
//   the tab would end. The host ends a CLI by that group (service.mjs); the trap lets the line go on.
// - $MURCOTT_BEGAN is a file the CLI's own first hook makes. A CLI that ends badly before that did not
//   take up the conversation, and a new one is started in its place, in the same terminal. So it is when
//   the host ended it because it stopped at a question instead ($MURCOTT_BEGAN.stop). One that ends well
//   was left by the person, and the tab ends with it; the next start does not try the same again (.over).
const line = name => `
set +m; trap : TERM
if [ -n "$MURCOTT_MEMBER_DOOR" ]; then export PATH="$MURCOTT_MEMBER_DOOR/bin:$PATH"; fi
__murcott_r=$1; shift
if [ -n "$__murcott_r" ]; then
  : > "$MURCOTT_BEGAN.try"
  ${name} --resume "$__murcott_r" "$@"
  __murcott_c=$?
  if [ -e "$MURCOTT_BEGAN" ]; then exit $__murcott_c; fi
  if [ $__murcott_c = 0 ] && [ ! -e "$MURCOTT_BEGAN.stop" ]; then : > "$MURCOTT_BEGAN.over"; exit 0; fi
  printf '\\nMurcott: the last conversation could not be continued. Starting a new one.\\n'
fi
${name} "$@"
exit $?`

export function command(agent, how, { resume = null, args, member = false, cwd }) {
  if (agent === 'codex') {
    // Codex resumes via the native subcommand, not Claude's --resume flag.
    // Never select --last or silently fall back to a different conversation.
    const words = [...(resume ? ['resume',resume] : []),...args]
    return typeof how === 'string' ? [how,...words] : [how.shell,'-ilc','set +m; builtin cd -- "$1" || exit 1; shift; codex "$@"','codex',cwd,...words]
  }
  // By path there is no shell of theirs in between; going on with a conversation still needs the line.
  if (typeof how === 'string') return resume || member ? ['/bin/sh', '-c', line('"$0"'), how, resume ?? '', ...args] : [how, ...args]
  return [how.shell, '-ilc', line(agent), agent, resume ?? '', ...args]
}
