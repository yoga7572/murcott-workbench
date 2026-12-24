// How much of this computer the window, this host and its terminals use, for the resource panel. Read when
// asked, from the system's own list: number, parent, CPU, memory and name of a process. Never its
// arguments, which may hold secrets.
import { execFile } from 'node:child_process'
import os from 'node:os'
import { RpcError } from '../rpc/host.mjs'

/** → [{ pid, ppid, cpu, memory, name }] (percent of one core, bytes), or null when it cannot be read. */
export function readUsage() {
  return new Promise(done => execFile('/bin/ps', ['-axo', 'pid=,ppid=,pcpu=,rss=,comm='],
    { env: {}, timeout: 3000, maxBuffer: 8 * 1024 * 1024 }, (error, text) => done(error ? null : parseUsage(text))))
}
export const parseUsage = text => text.split('\n').flatMap(line => {
  const m = /^\s*(\d+)\s+(\d+)\s+([\d.]+)\s+(\d+)\s+(.+?)\s*$/.exec(line)
  return m ? [{ pid: Number(m[1]), ppid: Number(m[2]), cpu: Number(m[3]), memory: Number(m[4]) * 1024, name: m[5] }] : []
})

const sum = rows => rows.reduce((all, one) => ({ cpu: all.cpu + one.cpu, memory: all.memory + one.memory }), { cpu: 0, memory: 0 })

/**
 * `terminals()`: [{ worktree, parent, leaf, ptyId, pid }], pid null when the backend does not say.
 * `placeOf(worktree)`: { name, repoId, repoName }. `self`, `parent`: this process and the one that started it.
 */
export async function takeSnapshot({ usage = readUsage, terminals = async () => [], placeOf = () => null,
  self = process.pid, parent = process.ppid, clock = Date.now } = {}) {
  const list = await usage()
  if (!list?.length) throw new RpcError('usage_unavailable', 'How much memory is used could not be read.')
  const children = new Map(), known = new Map(list.map(p => [p.pid, p]))
  for (const p of list) if (p.pid !== p.ppid) children.set(p.ppid, [...children.get(p.ppid) ?? [], p])
  // Whatever was counted once is not counted again: a terminal may stand below this host.
  const counted = new Set()
  const tree = pid => {
    const rows = [], next = [known.get(pid)]
    for (let p = next.pop(); p; p = next.pop()) {
      if (counted.has(p.pid)) continue
      counted.add(p.pid); rows.push(p); next.push(...children.get(p.pid) ?? [])
    }
    return rows
  }

  const places = new Map(); let unknown = 0
  for (const t of await terminals()) {
    if (!known.has(t.pid) || counted.has(t.pid)) { unknown++; continue }
    if (!places.has(t.worktree)) places.set(t.worktree, [])
    places.get(t.worktree).push({ sessionId: t.ptyId, paneKey: `${t.parent}:${t.leaf}`, pid: t.pid, ...sum(tree(t.pid)) })
  }
  const worktrees = [...places].map(([worktreeId, sessions]) => {
    const place = placeOf(worktreeId) ?? {}
    return { worktreeId, worktreeName: place.name ?? worktreeId, repoId: place.repoId ?? worktreeId, repoName: place.repoName ?? place.name ?? worktreeId,
      ...sum(sessions), sessions, history: [] }
  })

  // The window is a program that started this host. Started by hand from a shell, the host stands alone.
  const window = /(^|\/)(Electron|Murcott)$/.test(known.get(parent)?.name ?? '') ? parent : null
  const rows = tree(window ?? self), main = rows.filter(p => p.pid === (window ?? self))
  const renderer = rows.filter(p => / Helper \(Renderer\)$/.test(p.name)), other = rows.filter(p => !main.includes(p) && !renderer.includes(p))
  const app = { ...sum(rows), main: sum(main), renderer: sum(renderer), other: sum(other), history: [] }

  const totalMemory = os.totalmem(), freeMemory = os.freemem(), total = sum([app, ...worktrees])
  // A CLI runs in a terminal and nowhere else, so what agents use beside the terminals is known: nothing.
  return { app, worktrees, unattributedTerminalCount: unknown, agentProcesses: { cpu: 0, memory: 0 },
    host: { totalMemory, freeMemory, availableMemory: freeMemory, availableMemorySource: 'free-memory', usedMemory: totalMemory - freeMemory,
      memoryUsagePercent: (totalMemory - freeMemory) / totalMemory * 100, cpuCoreCount: os.cpus().length, loadAverage1m: os.loadavg()[0] },
    processMemoryMetric: 'rss', totalCpu: total.cpu, totalMemory: total.memory, collectedAt: clock() }
}

export function registerMemoryRpc(host, options) {
  // The panel asks every two seconds, and more than one view may ask at once.
  let taking = null
  host.method('diagnostics.memory', () => taking ??= takeSnapshot(options).finally(() => { taking = null }))
}
