// The task line as the page asks for it. What a method does is the old host's own function; its refusals
// go out with their own code, words and details, so the page can say why something was refused.
import { RpcError } from '../rpc/host.mjs'
import { told } from '../ui/surface.mjs'
import { worktreeId } from '../repo/worktrees.mjs'
import { rulingsOf } from './rulings.mjs'

const bad = message => new RpcError('bad_request', message)
const object = p => p !== null && typeof p === 'object' && !Array.isArray(p)
const name = (p, key) => {
  if (typeof p[key] !== 'string' || !p[key].trim() || p[key].length > 512) throw bad(key + ' is required')
  return p[key]
}
async function refusing(work) {
  try { return await work() } catch (error) {
    if (error instanceof RpcError) throw error
    const { code, error: message, detail } = told(error)
    throw new RpcError(code, message, detail)
  }
}

// Changes. `at`: what the request is about, besides the project. `fields`: what else it may carry.
// `route` is the path of the old host for the same thing, so that one id is one request.
const onTask = (verb, fields, work) => ({ at: 'task', fields, route: id => '/ui/tasks/' + id + '/' + verb, work })
const onDispatch = (verb, fields, work) => ({ at: 'ref', fields, route: ref => '/ui/dispatch/' + ref + '/' + verb, work })
const WRITES = {
  'tasks.start': { fields: ['text', 'seat', 'title', 'acceptance', 'limits'], route: () => '/ui/start', work: (w, _, b) => w.start(b), needsChecks: true },
  'tasks.say': onTask('say', ['text', 'to', 'mode'], (w, id, b) => w.say(id, b)),
  'tasks.dispatch': { ...onTask('dispatch', ['seat', 'role', 'target', 'start', 'text'], (w, id, b) => w.begin(id, b)), needsChecks: true },
  'tasks.counter': onTask('counter', ['cand', 'text', 'path', 'line'], (w, id, b) => w.counter(id, b)),
  'tasks.resolveCounter': onTask('resolveCounter', ['cand', 'ref', 'text', 'judged'], (w, id, b) => w.resolveCounter(id, b)),
  'tasks.judge': onTask('judge', ['cand', 'verdict', 'text', 'seen', 'judged', 'check'], (w, id, b) => w.judge(id, b)),
  'tasks.check': onTask('check', ['cand'], (w, id, b, digest) => w.check(id, b, digest)),
  'tasks.dispatchOpen': onDispatch('open', [], (w, ref) => w.open(ref)),
  'tasks.dispatchSend': onDispatch('send', [], (w, ref) => w.send(ref)),
  'tasks.dispatchRelease': onDispatch('release', ['ignored'], (w, ref, b) => w.release(ref, b)),
  'tasks.recycleEmpty': { fields: ['items'], route: () => '/ui/recycle/empty', work: (w, _, b) => w.empty(b) }
}

export function registerTasksRpc(host, tasks, { tabs } = {}) {
  const read = (fields, answer) => p => {
    for (const key of Object.keys(p)) if (key !== 'project' && !fields.includes(key)) throw bad('unexpected field: ' + key)
    return answer(name(p, 'project'), p)
  }
  // Only identify an existing dispatch. Neither action takes the question or writes to the terminal.
  const aside = open => read(['task', 'ref'], (project, p) => tasks.use(project, async e => {
    const task = name(p, 'task'), ref = name(p, 'ref')
    const seat = e.config.seats.find(s => s.id === 'claude' && s.vendor === 'anthropic')
    const current = () => {
      const detail = e.surface.api.read.task(task)
      const dev = detail.cards.findLast(c => c.type === 'dispatch' && c.role === 'dev')
      return dev?.id === ref && dev.seat === seat.id && !dev.earlier &&
        ['sent', 'ended', 'received'].includes(dev.stage) ? detail : null
    }
    const miss = open ? null : false
    if (!tabs || !seat?.command?.[0] || !current()) return miss
    const terminal = await e.existingTerminal(ref, seat.command[0])
    const detail = current()
    if (!terminal || !detail) return miss
    if (!open) return true
    return tabs.openDispatch({ ...terminal, worktree: worktreeId(project, e.config.project.repo),
      title: seat.id + ' · ' + detail.task.title })
  }))
  const endpoints = {
    'tasks.canAskAside': aside(false),
    'tasks.openAside': aside(true),
    'tasks.state': read([], project => tasks.state(project)),
    'tasks.get': read(['task'], (project, p) => tasks.use(project, async e => {
      const task = name(p, 'task')
      await e.look()
      const detail = e.surface.api.read.task(task)
      const rulings = new Map(rulingsOf(e.book.ledger, e.book.records, task).map(r => [r.id, r]))
      const models = e.deliveryModels(task)
      return { ...detail, cards: detail.cards.map(card => {
        if (card.type === 'dispatch' && models.get(card.id)) return { ...card, model:models.get(card.id) }
        const ruling = rulings.get(card.id)
        return ruling ? { ...card, current: ruling.current, replaces: ruling.replaces,
          version: ruling.version, check: ruling.check, scope: ruling.scope, limits: ruling.limits, locations: ruling.locations } : card
      }) }
    })),
    'tasks.candidateFiles': read(['task', 'cand'], (project, p) => tasks.use(project, e =>
      e.surface.api.read.candidateFiles(name(p, 'task'), name(p, 'cand')))),
    'tasks.candidateDiff': read(['task', 'cand'], (project, p) => tasks.use(project, e =>
      e.surface.api.read.candidateDiff(name(p, 'task'), name(p, 'cand')))),
    'tasks.terminal': read(['task', 'ref'], (project, p) => tasks.use(project, e =>
      e.surface.api.read.terminal(name(p, 'task'), name(p, 'ref')))),
    'tasks.openPreview': read(['task', 'cand'], (project, p) => tasks.use(project, e => {
      if (!tabs) throw new RpcError('no_terminal_backend', 'This host has no terminals.')
      const cand = name(p, 'cand'), cwd = e.surface.api.read.previewFolder(name(p, 'task'), cand)
      return tabs.openPreview({ worktree: worktreeId(project, e.config.project.repo), cwd, title: cand.slice(0, 9) })
    })),
    'tasks.openTerminal': read(['task', 'ref'], (project, p) => tasks.use(project, async e => {
      const task = e.surface.api.read.task(name(p, 'task')), ref = name(p, 'ref')
      const card = task.cards.find(c => c.type === 'dispatch' && c.id === ref)
      if (!card) throw new RpcError('not_found', 'No such dispatch in this task.')
      const terminal = tabs && await e.existingTerminal(ref)
      if (!terminal) return null
      return tabs.openDispatch({ ...terminal, worktree: worktreeId(project, e.config.project.repo),
        title: card.seat + ' · ' + task.task.title })
    })),
    'tasks.rulings': read(['task'], (project, p) => tasks.rulings(project, p.task == null ? null : name(p, 'task'))),
    'tasks.recycle': read([], (project) => tasks.use(project, e => e.surface.api.read.state().recycle)),
    'tasks.settings': read(['checks', 'base'], (project, { checks, base }) =>
      tasks.settings(project, checks === undefined && base === undefined ? null : { checks, base }))
  }
  for (const [method, { at, fields, route, work, needsChecks }] of Object.entries(WRITES)) endpoints[method] = p => {
    const project = name(p, 'project'), about = at && name(p, at)
    const body = Object.fromEntries(Object.entries(p).filter(([key]) => key !== 'project' && key !== at))
    return tasks.use(project, e => e.surface.api.write(route(about), body, fields, (b, digest) => {
      // Asked only of new work: a request that went through before gets its old answer.
      if (needsChecks && !e.config.project.checks.length) throw new RpcError('no_checks', 'Say first which commands check a change in this project.')
      if (needsChecks && !e.config.seats.length) throw new RpcError('no_seat', 'No coding CLI was found that can be given this work.')
      return work(e.surface.api.work, about, b, digest)
    }))
  }
  for (const [method, answer] of Object.entries(endpoints)) host.method(method, (params, ctx) => refusing(async () => {
    if (ctx && 'caller' in ctx && !['desktop', 'paired-device'].includes(ctx.caller?.kind))
      throw new RpcError('forbidden', 'Use the private owner interface.')
    if (!object(params)) throw bad('parameters are required')
    return answer(params)
  }))
}
export const TASK_CAPABILITIES = ['tasks.v1']
