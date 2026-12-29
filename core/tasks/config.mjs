// What the task engine has to be told about one project. The old host reads it from app.json, which a
// person writes; here it is put together from what this host already knows, and nobody writes a file.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, delimiter, dirname, isAbsolute, join } from 'node:path'
import { git } from '../dispatch/workspace.mjs'
import { hash, keyOK, object } from '../host-store.mjs'
import { RpcError } from '../rpc/host.mjs'

const SEATS = { claude: { name: 'Claude Code', vendor: 'anthropic' } }
export const BASE = 'HEAD', MAX = 5, SECONDS = 600
const command = s => typeof s === 'string' && s.trim().length > 0 && s.length <= 32768 && !s.includes('\0')
const bad = message => new RpcError('bad_request', message)

/** The name a project has in the engine: its own id, or a stand-in when the engine would not take that. */
export const engineId = id => keyOK(id) ? id : 'p-' + hash(id).slice(0, 24)

// What a person set for each project, and the name its ledger has. One small file:
// { projects: { <project id>: { engine, checks?, base? } } }
export function openSettings(file) {
  let all = null
  function read() {
    if (all) return all
    if (!existsSync(file)) return all = { projects: {} }
    let found
    try { found = JSON.parse(readFileSync(file, 'utf8')) } catch {}
    // It is never written over: the commands in it are the person's.
    if (!object(found) || !object(found.projects)) throw new RpcError('settings_unreadable', 'The settings of the tasks cannot be read: ' + file, { path: file })
    return all = found
  }
  const own = id => Object.hasOwn(read().projects, id) ? read().projects[id] : null
  function save(id, patch) {
    const next = { ...read(), projects: { ...read().projects, [id]: { engine: engineId(id), ...own(id), ...patch } } }
    writeFileSync(file + '.next', JSON.stringify(next, null, 2) + '\n', { mode: 0o600, flush: true })
    renameSync(file + '.next', file)
    all = next
  }
  return {
    ids: () => Object.keys(read().projects),
    engine: id => own(id)?.engine ?? null,
    /** From here on this project has a ledger. */
    enter(id) { if (!own(id)) save(id, {}); return own(id).engine },
    get: id => ({ checks: own(id)?.checks ?? [], base: own(id)?.base ?? BASE }),
    put(id, { checks, base }) {
      if (checks !== undefined && !(Array.isArray(checks) && checks.length >= 1 && checks.length <= 64 && checks.every(command)))
        throw bad('checks must be 1 to 64 commands')
      if (base != null && !(typeof base === 'string' && /^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(base))) throw bad('base must be the name of a branch or a commit')
      save(id, { ...(checks === undefined ? {} : { checks }), ...(base === undefined ? {} : { base: base ?? BASE }) })
    }
  }
}

/** Why there can be no task line for this project at all, or null. */
export function projectProblem({ path, kind }) {
  const no = (code, message) => ({ code, message, path })
  const noGit = no('not_a_git_repository', 'This project is not a git repository. The task line needs git.')
  if (kind === 'folder') return noGit
  try { if (!statSync(path).isDirectory()) throw Error() } catch { return no('project_folder_missing', 'The folder of this project is not there: ' + path) }
  // The engine works on a checkout, by its real path; a bare repository has none.
  try { if (git(path, ['rev-parse', '--show-toplevel']).toString().replace(/\n$/, '') === path) return null } catch {}
  return noGit
}

// The project's own notes: what `.meta` in the project's folder names, else a folder of ours.
export function notesOf(path, own) {
  const link = join(path, '.meta')
  if (lstatSync(link, { throwIfNoEntry: false })) {
    try { const real = realpathSync(link); if (statSync(real).isDirectory()) return { meta: real, problem: null } } catch {}
    mkdirSync(own, { recursive: true, mode: 0o700 })
    return { meta: own, problem: { code: 'meta_unusable', message: '.meta does not lead to a folder, so rulings are kept with the host', path: link, to: own } }
  }
  mkdirSync(own, { recursive: true, mode: 0o700 })
  return { meta: own, problem: null }
}

/** Beside the workspaces of this project, in a folder no other project shares: the engine counts what is in it. */
export const treesOf = (repo, engine) =>
  join(repo.workspaces, basename(repo.path).replace(/\.git$/, '') + '.tasks-' + hash(engine).slice(0, 8))

function real(path) {
  // A folder that cannot be made is named by the engine, with the command that makes it.
  try { mkdirSync(path, { recursive: true, mode: 0o700 }); return realpathSync(path) } catch { return path }
}
const absolute = path => [...new Set(path.split(delimiter).filter(isAbsolute))]

/**
 * `repo`: a project as core/repo names it. `found`: { path, programs } of the person's shell (core/agent/cli.mjs).
 * `socket`: that of the terminal backend, or null.
 */
export function configOf({ repo, engine, settings, found, socket, dir }) {
  const path = absolute([found.path ?? process.env.PATH ?? '', dirname(process.execPath)].join(delimiter)).join(delimiter)
  const { meta, problem } = notesOf(repo.path, join(dir, 'meta', engine))
  return {
    config: {
      project: { id: engine, name: repo.displayName, owner: 'owner', repo: repo.path, meta, ...settings },
      worktrees: { parent: real(treesOf(repo, engine)), max: MAX },
      terminal: { backend: 'herdr', socket },
      seats: Object.entries(found.programs).filter(([id]) => SEATS[id])
        .map(([id, file]) => ({ id, ...SEATS[id], command: [file], path })),
      checks: { auto: true, seconds: SECONDS, path }
    },
    problem
  }
}

/** Everything this project still lacks that the engine does not find out itself. */
export function gapsOf({ config, problem, trouble }) {
  const gaps = [], { repo, base, checks } = config.project
  if (!checks.length) gaps.push({ code: 'no_checks', message: 'Say first which commands check a change in this project.' })
  if (!config.seats.length) gaps.push({ code: 'no_seat', message: trouble ?? 'No coding CLI was found as a program on the PATH of your shell.' })
  if (!config.terminal.socket) gaps.push({ code: 'no_terminal_backend', message: 'This host has no terminal backend, so no seat can be started.' })
  if (problem) gaps.push(problem)
  let tracked = false
  // Asked of git each time: the engine itself looks for the base only now and then.
  try { tracked = git(repo, ['ls-tree', '-z', base + '^{commit}', '--', '.meta']).length > 0 }
  catch { gaps.push({ code: 'base_missing', message: 'New work starts from ' + base + ', and this repository has no such commit.', base, path: repo }) }
  if (tracked) gaps.push({ code: 'meta_tracked', message: '.meta is part of a commit in this repository, so no working copy can be prepared.', path: join(repo, '.meta') })
  return gaps
}
