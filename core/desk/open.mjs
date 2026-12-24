// Hands a path of this computer to its system: shown in Finder, opened in the person's editor, or in the
// app its kind belongs to. An answer of success means it was done.
import { spawn } from 'node:child_process'
import { accessSync, closeSync, constants, existsSync, lstatSync, openSync, readSync, readlinkSync, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, extname, isAbsolute, join, resolve } from 'node:path'

// What macOS, or a runtime the person may have, runs or installs on a double-click.
const RUNS = new Set(('app command tool terminal action workflow scpt scptd applescript fileloc webloc inetloc mobileconfig pkg mpkg dmg ' +
  'kext prefpane osax iso img url jar js mjs cjs ts mts cts py pyc pyo pyw pyz pyzw rb pl pm lua php tcl sh bash csh ksh zsh fish run desktop ' +
  'exe com bat cmd msi ps1 vbs theme').split(' '))
// These are unpacked next to themselves by their app.
const ARCHIVES = new Set('zip tar gz tgz bz2 tbz tbz2 xz txz zst lz lzma z 7z rar cab war ear apk ipa xpi crx vsix nupkg'.split(' '))
const PROGRAM = [[0x7f, 0x45, 0x4c, 0x46], [0xfe, 0xed, 0xfa, 0xce], [0xfe, 0xed, 0xfa, 0xcf], [0xce, 0xfa, 0xed, 0xfe], [0xcf, 0xfa, 0xed, 0xfe], [0xca, 0xfe, 0xba, 0xbe]]

function head(path) {
  const fd = openSync(path, 'r'), buffer = Buffer.alloc(4096)
  try { return buffer.subarray(0, readSync(fd, buffer, 0, buffer.length, 0)) } finally { closeSync(fd) }
}
// 'open': the system may have it. 'text': it could run, but can be read. 'reveal': only shown in Finder.
// By every name a link goes through, and what cannot be looked at is only shown.
export function kindOf(path) {
  try {
    const names = [path]
    for (let at = path; names.length < 32 && lstatSync(at).isSymbolicLink();) names.push(at = resolve(dirname(at), readlinkSync(at)))
    const real = realpathSync(path), info = statSync(real)
    names.push(real)
    const kinds = names.map(name => extname(basename(name)).slice(1).toLowerCase()), runs = kinds.some(kind => RUNS.has(kind))
    if (info.isDirectory()) return runs ? 'reveal' : 'open'
    if (!info.isFile() || kinds.some(kind => ARCHIVES.has(kind))) return 'reveal'
    const executable = (info.mode & 0o111) !== 0
    if (!runs && !executable) return 'open'
    const bytes = head(real), program = PROGRAM.some(magic => magic.every((byte, i) => bytes[i] === byte))
    if (runs || program || bytes.subarray(0, 2).toString() === '#!' || kinds.includes('')) return program || bytes.includes(0) ? 'reveal' : 'text'
    return 'open' // a document on a shared disk is often marked executable
  } catch { return 'reveal' }
}

const canRun = path => { try { accessSync(path, constants.X_OK); return statSync(path).isFile() } catch { return false } }
// Editors whose command line tool is not on the PATH until the person asks the editor to put it there.
const BUNDLED = {
  code: ['Visual Studio Code.app/Contents/Resources/app/bin/code'],
  'code-insiders': ['Visual Studio Code - Insiders.app/Contents/Resources/app/bin/code'],
  cursor: ['Cursor.app/Contents/Resources/app/bin/cursor', 'Cursor.app/Contents/Resources/app/bin/code'],
  zed: ['Zed.app/Contents/MacOS/cli', 'Zed Preview.app/Contents/MacOS/cli']
}
function editorProgram(name, env) {
  const onPath = (env.PATH ?? '').split(delimiter).filter(isAbsolute).map(dir => join(dir, name)).find(canRun)
  if (onPath) return onPath
  const home = env.HOME || homedir(), apps = Object.hasOwn(BUNDLED, name) ? BUNDLED[name] : []
  return apps.flatMap(app => [join('/Applications', app), join(home, 'Applications', app)]).find(canRun) ?? null
}
const unquoted = text => /^(["']).*\1$/s.test(text) ? text.slice(1, -1) : text

// `open`: macOS's own command, which ends when it has handed the item over. `settleMs`: how long an editor
// may run before it counts as open.
export function createOpener({ open = '/usr/bin/open', env = process.env, settleMs = 2000, handOverMs = 20_000 } = {}) {
  // What is ours (the window's token among it) is not the editor's.
  const theirs = Object.fromEntries(Object.entries(env).filter(([name]) => !/^(MURCOTT_|ELECTRON_)/.test(name)))
  const behind = env.MURCOTT_WINDOW_HIDDEN === '1' ? ['-g'] : []
  // True when it ended well, false when it could not start or ended badly; `late` when it still runs then.
  const start = (program, args, ms = settleMs, late = true) => new Promise(done => {
    const child = spawn(program, args, { env: theirs, detached: true, stdio: 'ignore' })
    const timer = setTimeout(() => { child.unref(); done(late) }, ms)
    child.once('error', () => { clearTimeout(timer); done(false) })
    child.once('exit', code => { clearTimeout(timer); done(code === 0) })
  })
  const handOver = args => start(open, [...behind, ...args], handOverMs, false)
  const trouble = path => typeof path !== 'string' || !isAbsolute(path) ? { ok: false, reason: 'not-absolute' }
    : existsSync(path) ? null : { ok: false, reason: 'not-found' }
  const answer = did => did ? { ok: true } : { ok: false, reason: 'launch-failed' }

  async function reveal(path) {
    return trouble(path) ?? answer(await handOver(['-R', path]))
  }
  return {
    reveal,
    // `command`: the editor as the person set it, a name, a path, or a line with arguments.
    async editor({ path, command } = {}) {
      const wrong = trouble(path)
      if (wrong) return wrong
      const line = typeof command === 'string' ? command.trim() : ''
      if (!line) return answer(false)
      if (isAbsolute(unquoted(line)) && canRun(unquoted(line))) return answer(await start(unquoted(line), [path]))
      // A line of theirs is read by a shell; the path is an argument of that shell, never part of the line.
      if (/\s/.test(line)) return answer(await start('/bin/sh', ['-c', line + ' "$1"', 'sh', path]))
      const program = editorProgram(line, theirs)
      return answer(program !== null && await start(program, [path]))
    },
    // As a double-click would, but never for something that would run: 'opened', 'revealed',
    // 'open-in-editor' (it is text: the page shows it itself) or 'failed'.
    async file(path) {
      if (trouble(path)) return 'failed'
      const kind = kindOf(path)
      if (kind === 'text') return 'open-in-editor'
      if (kind === 'reveal') return (await reveal(path)).ok ? 'revealed' : 'failed'
      return await handOver([path]) ? 'opened' : 'failed'
    }
  }
}

export function registerDeskRpc(host, opener) {
  host.method('desk.reveal', params => opener.reveal(params?.path))
  host.method('desk.openEditor', params => opener.editor(params ?? {}))
  host.method('desk.openFile', params => opener.file(params?.path))
  host.method('desk.exists', params => (Array.isArray(params?.paths) ? params.paths : [])
    .map(path => typeof path === 'string' && isAbsolute(path) && existsSync(path)))
}
