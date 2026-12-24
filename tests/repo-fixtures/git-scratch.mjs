// Small repositories in a temporary directory, untouched by the git configuration of whoever runs this.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { createClientEvents } from '../../core/rpc/client-events.mjs'
import { createRpcHost } from '../../core/rpc/host.mjs'
import { createGit } from '../../core/repo/git.mjs'
import { registerRepoRpc } from '../../core/repo/rpc.mjs'

const isolated = { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' }

export function scratch(t) {
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), 'murcott-repo-')))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const env = { ...isolated, HOME: dir }
  const git = (cwd, ...args) => execFileSync('git', ['-C', cwd, ...args], { env, encoding: 'utf8', stdio: 'pipe' }).trim()
  const write = (file, text) => { mkdirSync(path.dirname(file), { recursive: true }); writeFileSync(file, text) }
  /** A repository on `main` with one commit holding a.txt, unless `commit` is false. */
  function repository(name, { commit = true, bare = false } = {}) {
    const root = path.join(dir, name)
    mkdirSync(root, { recursive: true })
    git(root, 'init', '-q', '-b', 'main', ...(bare ? ['--bare'] : []))
    git(root, 'config', 'user.name', 'Test')
    git(root, 'config', 'user.email', 'test@example.invalid')
    if (commit && !bare) {
      write(path.join(root, 'a.txt'), 'one\ntwo\n')
      git(root, 'add', '.')
      git(root, 'commit', '-qm', 'first')
    }
    return root
  }
  return { dir, env, git, write, repository, runner: createGit({ env }), home: path.join(dir, 'home') }
}

/** The host as the page meets it: ask by method, get the envelope; `announced` holds the events. */
export function projects(t, place, options = {}) {
  mkdirSync(place.home, { recursive: true })
  const host = createRpcHost({ runtimeId: 'r' }), events = createClientEvents(), announced = [], got = []
  const service = registerRepoRpc(host, { db: ':memory:', events, home: place.home, git: createGit({ env: place.env }),
    trash: async () => { throw new Error('this test brought no Trash') }, ...options })
  let closed = false
  const close = () => { if (!closed) { closed = true; return service.close() } }
  t.after(close)
  const connection = host.connection({ sendText: text => got.push(JSON.parse(text)), sendBinary() {}, close() {} })
  let count = 0
  async function send(method, params, stream) {
    const id = String(++count)
    await connection.onText(JSON.stringify({ id, method, params, ...(stream ? { stream } : {}) }))
    return got.filter(answer => answer.id === id)
  }
  const emit = events.emit
  events.emit = event => { announced.push(event); emit(event) }
  return { host, service, announced, got, close, connection,
    stream: (method, params) => send(method, params, true),
    raw: async (method, params) => (await send(method, params))[0],
    async ask(method, params) {
      const answer = (await send(method, params))[0]
      if (!answer.ok) throw Object.assign(new Error(answer.error.message), { code: answer.error.code })
      return answer.result
    } }
}

/** A Trash of the test's own, so that nothing lands in that of whoever runs it. */
export function fakeTrash(place) {
  const dir = path.join(place.dir, 'the-trash')
  mkdirSync(dir)
  return { dir, names: () => readdirSync(dir).sort(),
    trash: async files => { for (const file of files) renameSync(file, path.join(dir, path.basename(file))); return [] } }
}
