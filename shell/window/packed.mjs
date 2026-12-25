// What Murcott.app does before its window opens. In the repository start.sh does it.
//   <app>/Contents/Resources/bin   herdr-core, murcott-term, rg
//   <app>/Contents/Resources/app   the repository's folders that are needed at run time
import { execFile } from 'node:child_process'
import { accessSync, chmodSync, constants, existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { pathOf } from '../../core/agent/cli.mjs'
import { findCore } from '../../core/terminal/core-process.mjs'
import { botsOf, homeOf, placesOf, workspacesOf } from './home.mjs'
import { PROGRAMS, backendRuns, installPrograms } from './install.mjs'

const quote = text => "'" + text.replaceAll("'", "'\\''") + "'"
const failed = (step, error) => Object.assign(Error(error?.message ?? String(error)), { step, program: error?.program })

/** Makes the folder when it is not there. Throws when nothing can be written into it. */
export function writable(dir) {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  accessSync(dir, constants.W_OK | constants.X_OK)
}

/** `program`: the app's own executable, which is also the Node here. `note(row)`: one line for desk.log. */
export function createPacked({ repo, resources, program, env = process.env, note = () => {}, askPath = pathOf, find = findCore }) {
  // backend.mjs, as start.sh and stop.sh run it. → what it printed.
  const backend = (...words) => new Promise((yes, no) => {
    execFile(program, [path.join(repo, 'shell/window/backend.mjs'), ...words],
      { env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 120_000, maxBuffer: 1 << 24 }, (error, stdout, stderr) => {
        const said = stderr.trim().replace(/^murcott: /gm, '')
        if (error) return no(Error(said || error.message))
        if (said) note({ step: 'backend', said })
        yes(stdout.trim())
      })
  })

  // A Node for the host and for the hooks it writes. They name it by a path that stays the same when the
  // app is moved: a CLI that has been running for days still calls it.
  function writeNode(bin) {
    const file = path.join(bin, 'murcott-node')
    writeFileSync(file + '.new', `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quote(program)} "$@"\n`)
    chmodSync(file + '.new', 0o700)
    renameSync(file + '.new', file)
    return file
  }

  // An app opened from the Finder has next to no PATH. The person's git hooks and editors are on theirs.
  async function personsPath() {
    try { return (await askPath({ env })).trim() || env.PATH } catch (error) {
      note({ step: 'path', error: error.message })
      return env.PATH
    }
  }

  /** → what the host's environment needs. An error carries the `step` that failed. */
  async function start() {
    const searching = personsPath()
    let step = 'home'
    try {
      const home = homeOf(env), places = placesOf(home)
      for (const dir of [home, places.bin, places.run, places.state, places.config]) writable(dir)
      const node = writeNode(places.bin)
      step = 'programs'
      // The app has its own two; these name others for the scripts.
      delete env.MURCOTT_CORE; delete env.MURCOTT_TERM
      const done = await installPrograms({ home, from: Object.fromEntries(PROGRAMS.map(name => [name, path.join(resources, 'bin', name)])),
        inUse: () => backendRuns({ home, env, find }) })
      note({ step, ...done })
      step = 'page'
      const page = path.join(repo, 'desktop/out/window/local-index.html')
      if (!existsSync(page)) throw Error('not there: ' + page)
      step = 'backend'
      const socket = await backend('start')
      return { MURCOTT_CORE_SOCKET: socket, MURCOTT_TERM: path.join(places.bin, 'murcott-term'), MURCOTT_NODE: node,
        MURCOTT_RG: path.join(resources, 'bin/rg'), MURCOTT_BOTS_HOME: botsOf(home, env),
        MURCOTT_WORKSPACES_HOME: workspacesOf(home, env),
        PATH: await searching }
    } catch (error) { throw failed(step, error) }
  }

  return { start, backend, hostArguments: ['--import', pathToFileURL(path.join(repo, 'shell/window/as-node.mjs')).href] }
}

/** Lists what runs, asks once, and only then ends it. `words`: from words.mjs. → whether everything was ended. */
export async function stopAll({ backend, dialog, window, words }) {
  const ask = options => window() ? dialog.showMessageBox(window(), options) : dialog.showMessageBox(options)
  try {
    // Its first line is for a terminal window, in English; a terminal's line is indented.
    const lines = (await backend('list')).split('\n').filter(line => line.startsWith('  ')), SHOWN = 15
    const list = [lines.length ? words.running(lines.length) : words.none, ...lines.slice(0, SHOWN)]
    if (lines.length > SHOWN) list.push('  ' + words.more(lines.length - SHOWN))
    const { response } = await ask({ type: 'warning', buttons: [words.yes, words.no], defaultId: 1, cancelId: 1,
      message: words.question, detail: list.join('\n') + '\n\n' + words.ends })
    if (response !== 0) return false
    await backend('stop', '--yes')
    return true
  } catch (error) {
    await ask({ type: 'error', buttons: [words.ok], message: words.failed, detail: error.message })
    return false
  }
}

export const menuTemplate = ({ stopAll, words }) => [
  { label: 'Murcott', submenu: [
    { role: 'about', label: 'About Murcott' },
    { type: 'separator' }, { role: 'services' },
    { type: 'separator' }, { role: 'hide', label: 'Hide Murcott' }, { role: 'hideOthers' }, { role: 'unhide' },
    { type: 'separator' }, { id: 'stop-all', label: words.stopAll, click: () => void stopAll() },
    // The terminals go on.
    { role: 'quit', label: words.quit }
  ] },
  { role: 'fileMenu' }, { role: 'editMenu' }, { role: 'viewMenu' }, { role: 'windowMenu' }
]
