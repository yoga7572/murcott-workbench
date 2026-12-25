// The terminal backend behind the window. It outlives the window: the CLIs in it go on.
//   node backend.mjs start   finds it, or starts it; prints its socket
//   node backend.mjs term    prints the path of murcott-term
//   node backend.mjs bots    prints where new bots and rooms get their folders
//   node backend.mjs workspaces  prints where new workspaces are made
//   node backend.mjs list    lists what runs in it; starts and ends nothing
//   node backend.mjs stop    lists what still runs in it, then ends it all (asks first at a terminal; --yes: does not)
import { mkdirSync } from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline/promises'
import { fileURLToPath } from 'node:url'
import { ensureCore, findCore, stopCore } from '../../core/terminal/core-process.mjs'
import { coreSocket } from '../../core/terminal/herdr.mjs'
import { asked } from '../../core/terminal/without.mjs'
import { SESSION, botsOf, coreEnv, findCoreProgram, findTermProgram, homeOf, placesOf, workspacesOf } from './home.mjs'

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const home = homeOf(), places = placesOf(home), session = SESSION, env = coreEnv(process.env, home)

async function start() {
  const bin = findCoreProgram({ home })
  findTermProgram({ home, repo }) // without it the terminals could not be shown
  // launchd may not start a program there, and one started without it can lose sight of the person's files.
  if (/^\/Users\/[^/]+\/(Desktop|Documents|Downloads)\//.test(home + '/')) {
    console.error(`murcott: ${home} is in a folder macOS guards. Starting takes 10 seconds longer, and terminals may be refused the files on the desktop. Better for daily use: the default place.`)
  }
  for (const dir of [home, places.run, places.state, places.config]) mkdirSync(dir, { recursive: true, mode: 0o700 })
  console.log((await ensureCore({ bin, session, env })).socket)
}

const oneLine = text => String(text ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim()
// Tabs of a CLI run it through a long line of the shell's; the title says more than that line.
const what = t => {
  const said = oneLine((asked(t.argv) ?? []).join(' '))
  return [said.length > 60 ? said.slice(0, 59) + '…' : said, oneLine(t.title), t.cwd].filter(Boolean).join('  ·  ')
}
// Prints what runs. → the backend and its live terminals, or null when there is no backend.
async function list() {
  const now = await findCore({ session, env })
  if (!now) return console.log("Murcott's terminal backend is not running."), null
  const { terminals } = await coreSocket(now.socket).call('terminal.list', { all: false })
  const live = terminals.filter(t => t.state === 'live')
  console.log(live.length ? `${live.length} terminal${live.length > 1 ? 's' : ''} still running:` : 'No terminal is running.')
  const rows = await Promise.all(live.map(t => coreSocket(now.socket).call('terminal.get', { terminal: t.address }).catch(() => t)))
  for (const t of rows) console.log(`  ${t.address}  ${what(t)}`)
  return { now, live }
}
async function stop() {
  const found = await list()
  if (!found) return
  const { now, live } = found
  if (live.length && process.stdin.isTTY && !process.argv.includes('--yes')) {
    const ask = createInterface({ input: process.stdin, output: process.stdout })
    const answer = await ask.question('End them all? [y/N] ')
    ask.close()
    if (!/^y(es)?$/i.test(answer.trim())) return console.log('Nothing was stopped.')
  }
  const stopped = await stopCore({ bin: findCoreProgram({ home }), session, env })
  // Its answer comes a moment before its end.
  for (let i = 0; i < 100 && alive(now.pid); ++i) await new Promise(r => setTimeout(r, 50))
  if (alive(now.pid)) throw Error(`The backend (process ${now.pid}) was asked to stop and still runs.`)
  console.log(stopped ? 'Stopped. An open Murcott window has to be opened again to get terminals back.' : 'It had stopped already.')
}
const alive = pid => { try { process.kill(pid, 0); return true } catch { return false } }

const verbs = { start, list, stop, bots: () => console.log(botsOf(home)), workspaces: () => console.log(workspacesOf(home)), term: () => console.log(findTermProgram({ home, repo })) }
try {
  const verb = verbs[process.argv[2]]
  if (!verb) throw Error('usage: backend.mjs start|list|stop|term|bots|workspaces')
  await verb()
} catch (error) {
  console.error('murcott: ' + (error?.message ?? error))
  process.exitCode = 1
}
