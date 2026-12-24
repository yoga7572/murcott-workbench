// A tab book with agents over terminals that only remember what they were asked.
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openAgents } from '../../core/agent/service.mjs'
import { openTabBook } from '../../core/pane/tabs.mjs'
import { handTimer, until } from '../patience.mjs'

export async function world(t, { installed = { claude: '/opt/my tools/claude' }, front = {}, agents: more = {}, tabs: book = {} } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'agent-world-')), created = [], inspected = [], logged = [], live = new Map()
  let agents, tabs, timer, last = 0, seq = 0
  const terminals = {
    async create(spec) { const handle = 't' + ++last + '@' + (1000 + last); created.push(spec); live.set(handle, spec.labels); return { handle } },
    async list() { return [...live].map(([handle, labels]) => ({ handle, labels, alive: true })) },
    async kill(handle) { live.delete(handle) }
  }
  const terminal = {
    async inspect(h) {
      inspected.push(h.label)
      const alive = live.get(h.address + '@' + h.created)?.murcott_dispatch === h.label
      return { alive, idle: alive ? x.idle : null, turn: 0, status: x.status ?? (x.idle ? 'idle' : 'working'), ...front }
    }
  }
  // `status`: what the backend says of the terminal when that is not simply idle or working.
  const x = { idle: true, status: null, root, created, inspected, logged, live, installed,
    get agents() { return agents }, get tabs() { return tabs }, get timer() { return timer },
    async open() {
      timer = handTimer()
      agents = openAgents({ dir: join(root, 'agent'), db: join(root, 'seat.sqlite'), terminal, find: async () => x.installed,
        after: timer.after, everyMs: 500, log: text => logged.push(text), ...more })
      tabs = await openTabBook({ path: join(root, 'pane.sqlite'), terminals, agents, resolveCwd: () => root, ...book })
    },
    close() { tabs.close(); agents.close() },
    // The hook script's own file format; tests/agent-core.test.mjs goes through the script.
    hook(seat, name, fields = {}) {
      writeFileSync(join(root, 'agent/spool', String(++seq).padStart(6, '0') + '.json'),
        JSON.stringify({ seat, at: Date.now(), event: { session_id: 's-1', hook_event_name: name, ...fields } }))
    },
    // One turn of the host's own clock, to its end.
    async round() { if (timer.ring(500) !== 1) throw Error('no round was due'); await until(() => timer.lengths().length === 1) },
    spool: () => readdirSync(join(root, 'agent/spool')).filter(f => f.endsWith('.json'))
  }
  await x.open()
  t.after(() => { x.close(); rmSync(root, { recursive: true, force: true }) })
  return x
}
