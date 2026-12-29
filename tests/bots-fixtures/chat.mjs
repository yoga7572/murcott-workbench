// Bots over a real tab book and a real seat driver; only the terminals and the CLI are pretended.
import { join } from 'node:path'
import { openAgents } from '../../core/agent/service.mjs'
import { createBotChats } from '../../core/bots/chats.mjs'
import { openTabBook } from '../../core/pane/tabs.mjs'
import { handTimer, until } from '../patience.mjs'
import { fixture } from './catalog.mjs'

export async function chatWorld(t) {
  // Closed before the catalogue is, so this one's cleaning up goes first.
  const clean = []
  t.after(async () => { for (const f of clean) await f() })
  const f = fixture({ after: fn => clean.push(fn) }), live = new Map(), started = []
  let last = 0
  const x = { ...f, live, started, installed: { claude: '/opt/claude' }, renewed: [],
    // What a terminal says of itself beyond being there, by handle; and the processes of this Mac (null: cannot tell).
    facts: new Map(), processes: null, typed: [], bots: null, book: null, agents: null, chats: null, timer: null,
    async start() {
      x.bots = f.open(); x.timer = handTimer()
      const name = key => key.startsWith('folder:') ? x.bots.homes.nameOf(key.slice(7)) : null
      const path = key => key.startsWith('folder:') ? x.bots.homes.pathOf(key.slice(7)) : f.dir
      const terminal = { async inspect(h) {
        const handle = h.address + '@' + h.created
        return { alive: live.get(handle)?.labels.murcott_dispatch === h.label, idle: true, turn: 0, status: 'idle', ...x.facts.get(handle) }
      }, async send(h, text) { x.typed.push(text); return { turn: 0, started: true } } }
      x.agents = openAgents({ dir: join(f.dir, 'agent'), db: join(f.dir, 'seat.db'), terminal, find: async () => x.installed,
        processes: async () => x.processes, after: x.timer.after, everyMs: 500, log() {} })
      const terminals = {
        async create(spec) {
          await x.held
          const handle = 't' + ++last + '@' + (1000 + last)
          started.push(spec); live.set(handle, spec)
          return { handle }
        },
        async list() { return [...live].map(([handle, { labels }]) => ({ handle, labels, alive: true })) },
        async inspect(handle) { return { alive: live.has(handle), ...x.facts.get(handle) } },
        async kill(handle) { live.delete(handle) }
      }
      x.book = await openTabBook({ path: join(f.dir, 'pane.db'), terminals, agents: x.agents, processes: async () => x.processes, resolveCwd: async key => path(key), nameOf: name })
      x.chats = createBotChats({ bots: x.bots, book: x.book, driver: x.agents.seats, rescan: () => x.agents.refresh(),
        modelResume: x.agents.modelResume,
        renewed: e => { x.renewed.push(e); x.notice?.(e) } })
    },
    stop() { x.book.close(); x.agents.close(); f.close() },
    async restart() { x.stop(); await x.start() },
    async round() { x.timer.ring(500); await until(() => x.timer.lengths().length === 1) },
    where: bot => ({ worktree: 'folder:' + bot.folderWorkspaceId }),
    tabs: bot => x.book.list(x.where(bot)).tabs
  }
  await x.start()
  clean.unshift(() => x.stop())
  return x
}
