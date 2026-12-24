// Where the person's own coding CLIs are. The window is started without a login, so its PATH says little;
// the login shell is asked once for the PATH a terminal of theirs would have, and the lookup is done here.
import { spawn } from 'node:child_process'
import { constants } from 'node:fs'
import { access, stat } from 'node:fs/promises'
import { delimiter, isAbsolute, join } from 'node:path'
import { after as wait } from '../after.mjs'

// Only what has been watched working: hooks and states of other CLIs are not known yet.
const KNOWN = ['claude']
const MARK = '__murcott_path__'
const LIMIT = 1024 * 1024

// Null when the shell does not answer in time. Its startup files may print anything around the answer.
export function loginPath({ env = process.env, timeoutMs = 10_000, after = wait } = {}) {
  // What is ours (the window's token among it) is none of the startup files' business.
  const theirs = Object.fromEntries(Object.entries(env).filter(([name]) => !name.startsWith('MURCOTT_')))
  return new Promise(resolve => {
    let text = '', settled = false
    // A session of its own: an interactive shell must not reach for the terminal the host was started from,
    // and what it started ends with it when time is up.
    const child = spawn(env.SHELL || '/bin/zsh', ['-ilc', `printf '\\n%s%s%s\\n' ${MARK} "$PATH" ${MARK}`],
      { env: theirs, detached: true, stdio: ['ignore', 'pipe', 'ignore'] })
    const finish = (value, stop) => {
      if (settled) return
      settled = true
      cancel()
      if (stop && child.pid) try { process.kill(-child.pid, 'SIGKILL') } catch {}
      child.stdout.destroy()
      child.unref()
      resolve(value)
    }
    const cancel = after(timeoutMs, () => finish(null, true))
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      text += chunk
      const from = text.indexOf(MARK) + MARK.length, to = text.indexOf(MARK, from)
      if (from >= MARK.length && to >= 0) finish(text.slice(from, to))
      else if (text.length > LIMIT) finish(null, true)
    })
    child.on('error', () => finish(null))
    child.on('close', () => finish(null))
  })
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

// Agent id -> full path of its executable, for those that are installed.
export async function findAgents(options) {
  const path = await loginPath(options)
  if (path === null) return {}
  const found = await Promise.all(KNOWN.map(async name => [name, await lookup(name, path)]))
  return Object.fromEntries(found.filter(([, file]) => file))
}
