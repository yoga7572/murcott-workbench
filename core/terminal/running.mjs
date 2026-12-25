// What runs in a terminal now: whether the CLI is still in it, and whether something else is. Both answer
// true, false or null; null is "cannot be told", and is never to be read as false.
// `fact` is what inspect() in herdr.mjs says; `list` is what processes() below says, or null.
import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { basename } from 'node:path'

const SHELLS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh', 'fish', 'csh', 'tcsh', 'nu', 'xonsh', 'elvish', 'pwsh'])
const nameOf = path => basename(String(path ?? '')).replace(/^-/, '')
const isShell = path => SHELLS.has(nameOf(path))
const pidOf = v => Number.isSafeInteger(v?.pid) ? v.pid : null

// Every process of this Mac by number and name, without its arguments: those may hold secrets.
export function processes() {
  return new Promise(done => execFile('/bin/ps', ['-axo', 'pid=,ppid=,pgid=,comm='], { env: {}, timeout: 3000, maxBuffer: 8 * 1024 * 1024 }, (error, text) => {
    if (error) return done(null)
    done(text.split('\n').flatMap(line => {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
      return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), name: m[4] }] : []
    }))
  }))
}
function under(list, pid) {
  const found = new Set([pid])
  for (let size = 0; size !== found.size;) {
    size = found.size
    for (const p of list) if (found.has(p.ppid)) found.add(p.pid)
  }
  return list.filter(p => found.has(p.pid))
}
// Besides shells, what shares the process group of the terminal's own program. An agent's line keeps its
// CLI there (core/agent/cli.mjs); what the person's startup files put in the background is not in it.
const beside = (list, pid) => list.filter(p => p.pgid === pid && !isShell(p.name))

export function holdsCli(fact, list, cli = 'claude') {
  if (fact?.alive === false) return false
  const own = pidOf(fact), front = pidOf(fact?.foreground)
  if (fact?.alive !== true || own === null || front === null || !list?.some(p => p.pid === own)) return null
  if (under(list, own).some(p => nameOf(p.name) === cli)) return true
  // Under another process name, but started from a path that says what it is.
  if (fact.foreground.argv?.some(a => String(a).split('/').some(part => part === cli || part === cli + '-code')) && front !== own) return true
  return front !== own || !beside(list, own).length ? false : null
}

// Which of the CLIs a person may have typed into a shell is in it: a name, false, or null for "cannot be told".
const TYPED = ['claude', 'codex', 'grok', 'gemini', 'opencode'], RUNNERS = new Set(['node', 'bun', 'deno', 'python', 'python3'])
export function typedCli(fact, list) {
  // What says which program it is: its own name, or the file an interpreter was given; not a document.
  const argv = fact?.foreground?.argv ?? [], runner = RUNNERS.has(nameOf(argv[0]))
  const seen = runner ? fact : { ...fact, foreground: { ...fact?.foreground, argv: argv.slice(0, 1) } }
  const said = TYPED.map(cli => [cli, holdsCli(seen, list, cli)]), found = said.find(([, held]) => held === true)
  if (found) return found[0]
  // `null` for a program that took the shell's place is an answer when its own name says what it is.
  if (![pidOf(fact), pidOf(fact?.foreground)].every(pid => list?.some(p => p.pid === pid))) return null
  return said.some(([, held]) => held === null) && runner ? null : false
}

// A shell that waits for a command, not one that runs a script or a line it was given.
const atPrompt = argv => isShell(argv[0]) && argv.slice(1).every(a => /^(-[il]+|--login)$/.test(a))

// Does a program of the person's hold this terminal? `agent`: it was opened for a CLI, which is not counted.
// Only what is in front is seen; a job sent to the background is not.
export function holdsWork(fact, list, { agent = null } = {}) {
  if (fact?.alive === false) return false
  const own = pidOf(fact), front = pidOf(fact?.foreground), argv = fact?.foreground?.argv
  if (fact?.alive !== true || own === null || front === null || !argv?.length) return null
  if (front !== own) return !atPrompt(argv) && !(agent && nameOf(argv[0]) === agent)
  if (!agent) return isShell(fact.argv?.[0]) && !isShell(argv[0])
  return list ? beside(list, own).some(p => nameOf(p.name) !== agent) : null
}

// A program's name and nothing else. One that writes its own title (npm, redis) has its arguments in the
// name ps gives, so a path ends where the file does, and any other name at its first space.
function programName(name) {
  const words = String(name).trim().split(' ')
  if (name.startsWith('/')) for (let n = 1; n <= words.length; n++) {
    const file = words.slice(0, n).join(' ')
    try { if (statSync(file).isFile()) return basename(file) } catch {}
  }
  return nameOf(words[0])
}
// The names of the programs that hold this terminal now, the CLI of an agent's among them; [] for a shell
// that waits for a command. As above, a job sent to the background is not seen. Null: cannot be told.
export function programsIn(fact, list) {
  if (fact?.alive === false) return []
  const front = pidOf(fact?.foreground), argv = fact?.foreground?.argv, at = front !== null && list?.find(p => p.pid === front)
  if (fact?.alive !== true || !at) return null
  const names = list.filter(p => p.pgid === at.pgid && !isShell(p.name)).map(p => programName(p.name))
  if (names.length) return [...new Set(names)]
  return argv?.length ? atPrompt(argv) ? [] : [nameOf(at.name)] : null
}
