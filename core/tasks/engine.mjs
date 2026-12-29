// The task line in this host: one engine for each project, made when somebody first asks for it, and one
// socket for all seats to deliver through. The engine itself is the old host's (core/ui/surface.mjs).
import { existsSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { after as wait } from '../after.mjs'
import { createDispatch } from '../dispatch/dispatch.mjs'
import { KEEP_DAYS, openRecycle } from '../dispatch/recycle.mjs'
import { privateDir } from '../host-store.mjs'
import { startHost } from '../host.mjs'
import { RpcError } from '../rpc/host.mjs'
import { createActivity, sessionHomes } from '../ui/activity.mjs'
import { deliveryModels } from './delivery-model.mjs'
import { settled } from '../ui/cards.mjs'
import { openRecords } from '../ui/store.mjs'
import { createSurface } from '../ui/surface.mjs'
import { MAX, configOf, gapsOf, notesOf, openSettings, projectProblem } from './config.mjs'
import { openRulings, rulingsOf } from './rulings.mjs'

const LOOKUP_AGAIN = 10_000, SWEEP = 3_600_000
const unreachable = () => { throw Object.assign(Error('no terminal backend'), { code: 'terminal_unreachable', notSent: true }) }
// Without a terminal backend what was done can still be read.
const NO_TERMINAL = { list: async () => unreachable(), create: async () => unreachable(), send: async () => unreachable(),
  read: async () => unreachable(), close: async () => unreachable(),
  inspect: async () => ({ alive: null, exit: null, foreground: null, idle: null, turn: null, status: null }) }

const copyLeft = tree => !!tree?.identity && existsSync(tree.cwd)
/** Whether anything here still waits for a terminal, a check or the person's verdict. */
export function unfinished(ledger, records, fleet) {
  if (records.waiting().length || records.handovers().length) return true
  return ledger.tasks().some(task => {
    const view = ledger.view(task), live = new Set(view.lines.filter(l => !l.voided).map(l => l.job)), jobs = new Map()
    for (const { command: c } of view.history) {
      if (c.kind === 'dispatch') jobs.set(c.job, { dispatch: c })
      else if (['candidate', 'receipt', 'judge'].includes(c.kind) && jobs.has(c.job)) jobs.get(c.job)[c.kind] = c
    }
    // A review has no verdict of its own: it is over with its receipt, once its copy has been put away.
    return [...jobs].some(([job, j]) => j.dispatch.role === 'review' ? live.has(job) && !j.receipt || copyLeft(fleet.route(j.dispatch.id)?.tree)
      : live.has(job) && !settled(j))
  })
}

/**
 * `project(id)`: the project as core/repo knows it, or null. `programs()`: { path, programs }, the CLIs and
 * the PATH of the person's shell. `backend`: core/terminal/herdr.mjs opened on `socket`, or null.
 */
export async function openTasks({ dir, project, programs, backend = null, socket = null, emit = () => {}, clock = Date.now, after = wait,
  homes = sessionHomes(), hasPreview, log = text => console.error('murcott tasks: ' + text) }) {
  privateDir(dir)
  const root = realpathSync(dir), settings = openSettings(join(root, 'projects.json'))
  const books = new Map() // engine id -> what stays open for a project while its engine comes and goes
  const engines = new Map() // project id -> promise of its engine
  const telling = new Set(), said = new Set()
  let link = null, found = null, closing = null

  const report = error => { const text = String(error?.message ?? error); if (!closing && !said.has(text)) { said.add(text); log(text) } }
  // Many changes of one moment are one event.
  function tell(id) {
    if (closing || telling.has(id)) return
    telling.add(id)
    setImmediate(() => { telling.delete(id); if (!closing) emit({ type: 'tasksChanged', project: id }) })
  }
  const lookup = () => found ??= Promise.resolve().then(programs).then(
    r => { if (!Object.keys(r.programs).length) found = null; return r },
    e => { found = null; report(e); return { path: null, programs: {}, trouble: String(e?.message ?? e) } })

  // --- the ledgers and the socket
  function arrived(engine, event) {
    const book = books.get(engine)
    if (!book || closing) return
    book.records.putTime(event, clock())
    book.rulings?.write()
    if (book.surface) book.surface.changed()
    else { tell(book.id); engineOf(book.id).catch(report) } // a seat that was still at work when its engine was not
  }
  function linked() {
    let api
    return link ??= startHost({ root, ownerFiles: false, empty: true, clock, onAppend: arrived,
      surface({ engine }) { api = engine; return async () => false } })
      .then(host => ({ ...host, api }), error => { link = null; throw new RpcError('tasks_unavailable', 'The task line cannot start: ' + error.message) })
  }
  async function open(id) {
    const host = await linked(), engine = settings.enter(id)
    if (!books.has(engine)) {
      host.add(engine, 'owner')
      const ledger = host.api.local(engine), spool = join(ledger.dir, 'dispatch')
      privateDir(spool)
      books.set(engine, { id, engine, ledger, spool, records: openRecords(ledger.dir), rulings: null, surface: null })
    }
    return books.get(engine)
  }
  const partsOf = (book, terminal) => ({ fleet: createDispatch({ terminal, spool: book.spool }),
    recycle: openRecycle(join(root, 'recycle', book.engine), { clock, changed: () => book.surface?.changed() }) })

  // --- one engine
  async function build(id, repo) {
    const problem = projectProblem(repo)
    if (problem) throw Object.assign(new RpcError(problem.code, problem.message, { path: problem.path }), { gap: problem })
    const programs = await lookup(), book = await open(id), host = await linked()
    const { config, problem: notes } = configOf({ repo, engine: book.engine, settings: settings.get(id), found: programs, socket, dir: root })
    const { fleet, recycle } = partsOf(book, backend ?? NO_TERMINAL)
    const busy = () => unfinished(book.ledger, book.records, fleet)
    book.rulings = openRulings({ meta: config.project.meta, ledger: book.ledger, records: book.records })
    const surface = book.surface = createSurface({ config, ledger: book.ledger, socket: host.socket, fleet, backend: backend ?? NO_TERMINAL, recycle,
      records: { ...book.records, close() {} }, activity: createActivity({ homes, clock }), sessions: null, clock, after,
      taskLine: true, hasPreview, watching: () => !!project(id) && busy() })
    surface.api.subscribe(() => tell(id))
    book.rulings.write()
    await surface.start(null)
    return { id, book, config, surface, recycle, busy, existingTerminal: fleet.existing, users: 0, at: clock(),
      deliveryModels: deliveryModels({ home:homes.claude, fleet, ledger:book.ledger }),
      gaps() {
        book.rulings.write()
        return [...gapsOf({ config, problem: notes, trouble: programs.trouble }), book.rulings.problem()].filter(Boolean)
      },
      // Fresh facts for whoever asks, also when nobody watches the terminals.
      async look() { if (!busy()) await surface.api.look().catch(() => {}) },
      async close() { book.surface = null; await surface.close() } }
  }
  // Something it was made from is different now. Never taken down under work that is going on.
  function outdated(e, repo) {
    if (e.users) return false
    if (!e.config.seats.length) return clock() - e.at > LOOKUP_AGAIN
    return !e.busy() && (repo.path !== e.config.project.repo ||
      notesOf(repo.path, join(root, 'meta', e.book.engine)).meta !== e.config.project.meta)
  }
  function engineOf(id) {
    if (closing) return Promise.reject(new RpcError('closing', 'The host is closing.'))
    const repo = project(id), before = engines.get(id)
    const next = (async () => {
      const e = before && await before.catch(() => null)
      if (e && repo && !outdated(e, repo)) return e
      if (e) await e.close()
      if (!repo) throw new RpcError('repo_not_found', 'This project is no longer in Murcott.')
      return build(id, repo)
    })()
    engines.set(id, next)
    next.catch(() => { if (engines.get(id) === next) engines.delete(id) })
    return next
  }
  async function use(id, work) {
    const e = await engineOf(id)
    e.users++
    try { return await work(e) } finally { e.users-- }
  }

  /** The state of a project that can have no task line, in the shape of any other. */
  const bare = (id, repo, gap) => ({ available: false, project: { id, name: repo.displayName, checks: { commands: [], auto: true } }, setup: [gap],
    worktrees: { used: null, max: MAX, held: [] }, recycle: { days: KEEP_DAYS, items: [] }, terminal: { backend: 'herdr', reachable: false },
    seats: [], tasks: [], queues: { decide: [], anomalies: [], review: [] } })

  // --- after a restart
  // The seats went on without us, so the socket is there again before anybody opens a page, and a
  // project with work under way is watched again.
  async function resume() {
    let ids = []
    try { ids = settings.ids(); if (ids.length) await linked() } catch (e) { return report(e) }
    for (const id of ids) try {
      const book = await open(id), { fleet, recycle } = partsOf(book, NO_TERMINAL)
      const busy = unfinished(book.ledger, book.records, fleet)
      recycle.sweep(); await recycle.close()
      if (busy && project(id)) engineOf(id).catch(report)
    } catch (e) { report(e) }
  }
  const sweeping = setInterval(() => {
    for (const e of engines.values()) e.then(({ recycle }) => recycle.sweep()).catch(() => {})
  }, SWEEP)
  sweeping.unref()
  await resume()

  return {
    use,
    // Sharing an existing ledger with a room must not set up tasks, run git,
    // rewrite a notes file or start an engine in an unopened project.
    roomRulings(id) {
      const engine = settings.engine(id)
      if (!engine) return []
      const book = books.get(engine)
      if (book?.id !== id) throw new RpcError('roomRulingsUnavailable', 'The current rulings are unavailable.')
      return rulingsOf(book.ledger, book.records)
    },
    async state(id) {
      try {
        return await use(id, async e => {
          await e.look()
          const s = e.surface.api.read.state()
          return { available: true, ...s, project: { ...s.project, id, name: project(id)?.displayName ?? s.project.name },
            setup: [...e.gaps(), ...s.setup.filter(g => g.code !== 'base_missing' && (socket || g.code !== 'terminal_unreachable'))] }
        })
      } catch (error) {
        const repo = project(id)
        if (!error.gap || !repo) throw error
        return bare(id, repo, error.gap)
      }
    },
    rulings: (id, task) => use(id, ({ book: { ledger, records } }) => {
      if (task !== null && !ledger.tasks().includes(task)) throw new RpcError('not_found', 'no such task')
      return { rulings: rulingsOf(ledger, records, task) }
    }),
    /** Reads, or changes what is given and answers with what holds then. */
    async settings(id, patch) {
      const repo = project(id)
      if (!repo) throw new RpcError('repo_not_found', 'This project is no longer in Murcott.')
      if (patch) {
        const problem = projectProblem(repo)
        if (problem) throw new RpcError(problem.code, problem.message, { path: problem.path })
        settings.put(id, patch)
        const e = await engines.get(id)?.catch(() => null)
        if (e) Object.assign(e.config.project, settings.get(id))
        tell(id)
      }
      return { project: id, ...settings.get(id) }
    },
    close() {
      return closing ??= (async () => {
        clearInterval(sweeping)
        await Promise.allSettled([...engines.values()].map(e => e.then(e => e.close())))
        const host = await link?.catch(() => null)
        await host?.close()
        for (const { records } of books.values()) records.close()
      })()
    }
  }
}
