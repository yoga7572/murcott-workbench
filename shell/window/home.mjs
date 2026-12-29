// Where Murcott keeps its things, and which programs it runs its terminals with.
//   <home>/window      the window's state: profile, databases, hook files
//   <home>/run, core   the terminal backend's own runtime, state and config folders
//   <home>/bin         murcott-term, and herdr-core in a bundle of its own (install-core.sh, bundle.mjs)
//   <home>/bots        the folders of bots and rooms, unless MURCOTT_BOTS_HOME names another place
//   <home>/workspaces  new workspaces, unless MURCOTT_WORKSPACES_HOME or the person's settings name another place
import { accessSync, constants, realpathSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { PROGRAM } from './bundle.mjs'

// Short on purpose: it is part of the socket's path. Never the person's own session of the backend.
export const SESSION = 'mur'
// macOS allows a socket path 103 bytes, and the backend first binds it under a name 16 bytes longer.
const SOCKET_LIMIT = 103, TEMPORARY = 16

// Without links on the way, also for a folder that is not there yet: a socket is known by one name only.
function straight(dir) {
  try { return realpathSync(dir) } catch { return dirname(dir) === dir ? dir : join(straight(dirname(dir)), basename(dir)) }
}

export function homeOf(env = process.env, trial = false) {
  if (env.MURCOTT_HOME) {
    if (!isAbsolute(env.MURCOTT_HOME)) throw Error(`MURCOTT_HOME must be a full path, not ${env.MURCOTT_HOME}`)
    return straight(resolve(env.MURCOTT_HOME))
  }
  return straight(join(env.HOME || homedir(), 'Library/Application Support', trial ? 'Murcott Trial' : 'Murcott'))
}

export function placesOf(home) {
  const run = join(home, 'run'), length = Buffer.byteLength(join(run, 'herdr-core', SESSION + '.sock')) + TEMPORARY
  if (length > SOCKET_LIMIT) {
    throw Error(`The folder ${home} is too long: the terminal backend's socket in it would take ${length} bytes and macOS allows ${SOCKET_LIMIT}. ` +
      `Set MURCOTT_HOME to a folder that is ${length - SOCKET_LIMIT} bytes shorter.`)
  }
  return { home, window: join(home, 'window'), bin: join(home, 'bin'), bots: join(home, 'bots'), run, state: join(home, 'core/state'), config: join(home, 'core/config') }
}

export const botsOf = (home, env = process.env) => env.MURCOTT_BOTS_HOME || placesOf(home).bots
export const workspacesOf = (home, env = process.env) => env.MURCOTT_WORKSPACES_HOME || join(home, 'workspaces')

// For the backend's own commands only. The window and what it starts keep the person's environment.
export function coreEnv(env, home) {
  const { run, state, config } = placesOf(home)
  const theirs = Object.fromEntries(Object.entries(env).filter(([name]) => !/^(HC_|MURCOTT_|ELECTRON_)/.test(name)))
  return { ...theirs, HC_SESSION: SESSION, XDG_RUNTIME_DIR: run, XDG_STATE_HOME: state, XDG_CONFIG_HOME: config }
}

const runs = path => {
  try { accessSync(path, constants.X_OK); return statSync(path).isFile() } catch { return false }
}
function find(name, variable, env, places) {
  if (env[variable]) {
    if (isAbsolute(env[variable]) && runs(env[variable])) return env[variable]
    throw Error(`${variable} names no program that can be run: ${env[variable]}`)
  }
  const found = places.find(runs)
  if (found) return found
  throw Error(`${name} is not there: ${places[0]}\nCopy it with shell/window/install-core.sh, or set ${variable} to its full path.`)
}
export const findCoreProgram = ({ env = process.env, home }) => find('The terminal backend', 'MURCOTT_CORE', env, [join(home, 'bin', PROGRAM)])
export const findTermProgram = ({ env = process.env, home, repo }) =>
  find('The terminal client (murcott-term)', 'MURCOTT_TERM', env, [join(home, 'bin/murcott-term'), join(repo, 'shell/term/target/debug/murcott-term')])
