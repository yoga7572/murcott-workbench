import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { RpcError } from '../rpc/host.mjs'
import { fitLayout, leaves, splitLeaf } from './layout.mjs'

// How many closed panes a workspace remembers, for the page to know them by.
const RETIRED = 64
// The page reads the code: only an RpcError's code and message leave the host.
export function fault(code) { return new RpcError(code, code) }
export function worktreeId(selector) {
  if (typeof selector !== 'string' || !selector.replace(/^id:/, '')) throw fault('invalid_worktree')
  return selector.replace(/^id:/, '')
}
// A chat's tab carries the id the page builds itself when it activates or closes one.
const chatTab = sessionId => 'agent-session:' + sessionId
export async function localCwd(id) {
  const path = id.slice(id.indexOf('::') >= 0 ? id.indexOf('::') + 2 : 0)
  return isAbsolute(path) && (await stat(path).catch(() => null))?.isDirectory() ? path : homedir()
}
// A local default palette, not a claim about the user's desktop theme.
const names = 'background foreground cursor cursorAccent selectionBackground selectionForeground black red green yellow blue magenta cyan white brightBlack brightRed brightGreen brightYellow brightBlue brightMagenta brightCyan brightWhite'.split(' ')
const values = '#171819 #dbdce0 #dbdce0 #171819 #405170 #ffffff #222222 #d66b6b #75bb91 #d9b873 #729be5 #b28dd4 #69b6bb #d0d0d0 #666666 #ff9292 #95dfb2 #fadc95 #a4c5ff #d5b6fa #92dbdd #ffffff'.split(' ')
const terminalTheme = { mode: 'dark', theme: Object.fromEntries(names.map((k,i) => [k, values[i]])) }

export async function openTabBook({ path, terminals, resolveCwd = localCwd, ids = randomUUID, clock = Date.now, agents = null,
  nameOf = () => null }) {
  const db = new DatabaseSync(path)
  const watchers = new Set()
  const opening = new Map()
  // Panes whose program is being ended. The page takes a pane away as it asks for this and saves its
  // layout at once; if the answer to that still named the pane, the page would draw it again, dead.
  const closing = new Set()
  db.exec('CREATE TABLE IF NOT EXISTS pane_books (worktree TEXT PRIMARY KEY, state TEXT NOT NULL)')
  const load = key => {
    const row = db.prepare('SELECT state FROM pane_books WHERE worktree=?').get(key)
    return row ? JSON.parse(row.state) : { key, epoch: 'empty:0', version: 0, group: null, active: null, panes: [] }
  }
  const books = () => db.prepare('SELECT worktree FROM pane_books ORDER BY worktree').all().map(r => load(r.worktree))
  function working(b, p) {
    const agentStatus = agents?.status(p.parent, { tabId: p.parent, leafId: p.leaf, terminal: p.public, worktreeId: b.key })
    return agentStatus ? { agentStatus } : {}
  }
  function project(b, { associations = true } = {}) {
    if (closing.size) {
      b = { ...b, panes: b.panes.map(p => ({ ...p })) }
      remove(b, p => closing.has(p.public))
    }
    // The person's own title first; then the workspace's name as it is now, where the host knows one.
    const name = nameOf(b.key)
    const chats = (b.chats ?? []).map(c => ({ type: 'agent-session', id: chatTab(c.sessionId), title: name || c.title,
      sessionId: c.sessionId, agent: c.agent, isActive: chatTab(c.sessionId) === b.active, ...(c.pinned ? { isPinned: true } : {}) }))
    const tabs = [...chats, ...b.panes.map(p => ({ type: 'terminal', id: p.parent + '::' + p.leaf, parentTabId: p.parent, leafId: p.leaf,
      title: p.custom || name || p.title, customTitle: p.custom, ptyId: p.pty, incarnationId: p.inc, terminalTheme: structuredClone(terminalTheme),
      parentLayout: structuredClone(p.layout), isActive: p.parent === b.active && p.leaf === p.layout.activeLeafId, status: 'ready', terminal: p.public,
      ...(p.agent ? { launchAgent: p.agent, ...working(b, p) } : {}) }))]
    const selected = tabs.find(t => t.isActive)
    const out = { worktree: b.key, publicationEpoch: b.epoch, snapshotVersion: b.version,
      activeGroupId: selected ? b.group : null, activeTabId: selected?.id ?? null, activeTabType: selected?.type ?? null, tabs }
    if (tabs.length) {
      out.tabGroups = [{ id: b.group, activeTabId: b.active, tabOrder: [...chats.map(c => c.id), ...new Set(b.panes.map(p => p.parent))] }]
      out.tabGroupLayout = { type: 'leaf', groupId: b.group }
    }
    // A pane that is only missing here is one the page thinks was lost, and it puts it back, dead. These
    // are the ones that were closed.
    if (b.retired?.length) out.retiredTerminalSurfaces = structuredClone(b.retired)
    if (associations && tabs.length) out.clientHostedPagesUnreconciled = false
    if (associations) out.agentSenderAssociations = {
      principals: [], peerFingerprint: '', associations: b.panes.map(p => ({ identity: p.public, paneKey: p.parent + ':' + p.leaf, worktreeId: b.key })),
      attachments: [], revision: { epoch: b.epoch, revision: b.version } }
    return out
  }
  function change(key, edit) {
    db.exec('BEGIN IMMEDIATE')
    let b, changed
    try {
      b = load(key)
      changed = edit(b)
      if (changed) {
        ++b.version
        b.epoch = 'pane:' + clock().toString(36) + ':' + b.version + ':' + ids()
        db.prepare('INSERT OR REPLACE INTO pane_books(worktree,state) VALUES (?,?)').run(key, JSON.stringify(b))
      }
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
    if (changed) for (const w of [...watchers]) {
      if (w.key !== undefined && w.key !== key) continue
      try { w.fn({ type: 'updated', ...project(b, { associations: false }) }) } catch { watchers.delete(w) }
    }
    return b
  }
  // The panes of one tab carry the same layout, and that layout names exactly those panes.
  function arrange(b, parent, layout) {
    const panes = b.panes.filter(p => p.parent === parent)
    const fitted = fitLayout(layout ?? panes[0].layout, panes)
    for (const p of panes) p.layout = fitted
  }
  function remove(b, predicate) {
    const panes = b.panes.filter(p => !predicate(p))
    if (panes.length === b.panes.length) return false
    const gone = b.panes.filter(predicate)
    b.panes = panes
    b.retired = [...(b.retired ?? []), ...gone.map(p => ({ parentTabId: p.parent, leafId: p.leaf, ptyId: p.pty,
      terminal: p.public, incarnationId: p.inc }))].slice(-RETIRED)
    for (const parent of new Set(gone.map(p => p.parent))) if (panes.some(p => p.parent === parent)) arrange(b, parent)
    settle(b)
    return true
  }
  const chatOf = (b, tabId) => b.chats?.find(c => chatTab(c.sessionId) === tabId)
  // What is shown must still be there: the last terminal takes over, else a chat.
  function settle(b) {
    if (chatOf(b, b.active) || b.panes.some(p => p.parent === b.active)) return
    b.active = b.panes.at(-1)?.parent ?? (b.chats?.length ? chatTab(b.chats.at(-1).sessionId) : null)
  }
  // A chat's tab is a view of a conversation: no terminal, no seat. Chats stand before the terminals.
  function putChat(b, { sessionId, title, agent, pinned = false }) {
    if (b.chats?.some(c => c.sessionId === sessionId)) return false
    b.chats = [...(b.chats ?? []), { sessionId, title, agent, pinned }]
    b.group ??= ids()
    b.active ??= chatTab(sessionId)
    return true
  }
  // Only the view goes. The terminal, and what runs in it, stays.
  const dropChat = (key, tabId) => change(key, b => {
    const chat = chatOf(b, tabId)
    if (!chat) return false
    b.chats = b.chats.filter(c => c !== chat)
    settle(b)
    return true
  })
  function lookup(terminal) {
    for (const b of books()) {
      const p = b.panes.find(p => p.public === terminal)
      if (p) return { handle: p.handle, terminal: p.public, cwd: p.cwd, worktree: b.key, parent: p.parent,
        leaf: p.leaf, ptyId: p.pty, incarnationId: p.inc, agent: p.agent ?? null }
    }
    throw fault('terminal_handle_stale')
  }
  const pick = (b, tabId, leafId) => b.panes.find(p =>
    (p.parent === tabId || p.parent + '::' + p.leaf === tabId) && (!leafId || leafId === p.leaf))
  const watch = (key, fn) => {
    const w = { key, fn }
    watchers.add(w)
    try {
      fn(key === undefined ? { type: 'snapshots', snapshots: books().map(b => project(b)) }
        : { type: 'snapshot', ...project(load(key)) })
    } catch (e) { watchers.delete(w); throw e }
    return () => watchers.delete(w)
  }
  // Ends these panes' programs. Those that did end leave the book even when another one would not.
  async function closePanes(key, panes) {
    for (const p of panes) closing.add(p.public)
    const results = await Promise.allSettled(panes.map(async p => terminals.kill(p.handle)))
    for (const p of panes) closing.delete(p.public)
    const ended = panes.filter((_, i) => results[i].status === 'fulfilled')
    // One that would not end is shown again, so that is a change too.
    const b = change(key, b => remove(b, x => ended.some(p => p.public === x.public)) || ended.length < panes.length)
    // Only the pane the agent runs in is its seat; a shell split off beside it is not.
    for (const p of ended) if (p.agent) void agents?.left(p.parent)
    const failed = results.find(r => r.status === 'rejected')
    if (failed) throw failed.reason
    return b
  }
  async function createOne(params, { chat, start } = {}) {
    const key = worktreeId(params.worktree)
    // A wish, not an address. Before the page has the host's group it makes one of its own, keeps it, and
    // names it here; it then puts the new tab there itself. As in the original host, a group this book does
    // not have is passed over: the tab goes into the one group there is, and the answer says which.
    if (params.targetGroupId != null && typeof params.targetGroupId !== 'string') throw fault('unknown_tab_group')
    // Plain local terminals, and agents the host knows how to start. Never silently turn a requested
    // agent/command launch into a shell (and never construct a command line from user text).
    const agent = agents && params.agent || null
    for (const k of ['command','shell','cwd','env','envToDelete','launchConfig','resumeProviderSession',
      'sourceChatFork','launchToken', ...(agent ? [] : ['agent','launchAgent','agentPrompt'])]) {
      if (params[k] != null && params[k] !== '') throw fault('unsupported_terminal_launch')
    }
    if (agent && (typeof agent !== 'string' || (params.launchAgent || agent) !== agent ||
        typeof (params.agentPrompt ?? '') !== 'string')) throw fault('unsupported_terminal_launch')
    const cwd = await resolveCwd(key), parent = ids(), leaf = ids()
    const create = ({ labels, ...launch } = {}) => terminals.create({ cwd, cols: 80, rows: 24, ...launch,
      labels: { worktree: key, parentTabId: parent, leafId: leaf, ...labels } })
    const { handle } = await (agent ? agents.launch({ ...start, id: parent, agent, prompt: params.agentPrompt }, create) : create())
    if (typeof handle !== 'string' || !handle) throw fault('invalid_terminal_handle')
    const pty = key + '@@' + ids(), inc = ids()
    const p = { parent, leaf, pty, inc, handle, ...(agent ? { agent } : {}), public: 'term_' + ids(), cwd,
      title: params.title?.trim() || basename(key.split('::').at(-1)) || 'Terminal', custom: params.title?.trim() || null,
      layout: { root: { type: 'leaf', leafId: leaf }, activeLeafId: leaf, expandedLeafId: null, ptyIdsByLeafId: { [leaf]: pty } } }
    const b = change(key, b => {
      b.group ??= ids()
      if (chat) putChat(b, chat)
      const after = pick(b, params.afterTabId)
      b.panes.splice(after ? b.panes.findLastIndex(p => p.parent === after.parent) + 1
        : chatOf(b, params.afterTabId) ? 0 : b.panes.length, 0, p)
      if (!b.active || params.select !== false) b.active = parent
      return true
    })
    return { tab: project(b).tabs.find(t => t.parentTabId === parent),
      publicationEpoch: b.epoch, snapshotVersion: b.version, frameSeq: b.version }
  }
  // One more terminal in the tab of `params.terminal`, always a plain shell: splitting an agent's tab
  // does not start a second agent.
  async function splitPane(params) {
    for (const k of ['command','env','cwd','inheritCwd','pane','newLeafId']) {
      if (params[k] != null && params[k] !== '') throw fault('unsupported_terminal_launch')
    }
    const from = lookup(params.terminal), key = from.worktree
    if (params.expectedIncarnationId && params.expectedIncarnationId !== from.incarnationId) throw fault('terminal_handle_stale')
    const size = params.initialSize
    // Where the person is now, as far as the backend can tell; else where that terminal started.
    const here = (await Promise.resolve(terminals.inspect?.(from.handle)).catch(() => null))?.foreground?.cwd
    const cwd = typeof here === 'string' && isAbsolute(here) && (await stat(here).catch(() => null))?.isDirectory() ? here : from.cwd
    const leaf = ids()
    const { handle } = await terminals.create({ cwd, cols: size?.cols ?? 80, rows: size?.rows ?? 24,
      labels: { worktree: key, parentTabId: from.parent, leafId: leaf } })
    if (typeof handle !== 'string' || !handle) throw fault('invalid_terminal_handle')
    const p = { parent: from.parent, leaf, pty: key + '@@' + ids(), inc: ids(), handle, public: 'term_' + ids(), cwd }
    let b
    try {
      b = change(key, b => {
        const source = b.panes.find(x => x.public === params.terminal)
        if (!source) throw fault('terminal_handle_stale') // closed while the shell was starting
        b.panes.splice(b.panes.indexOf(source) + 1, 0, Object.assign(p, { title: source.title, custom: source.custom }))
        const direction = params.direction === 'vertical' ? 'vertical' : 'horizontal'
        arrange(b, p.parent, { ...source.layout, root: splitLeaf(source.layout.root, source.leaf, leaf, direction),
          activeLeafId: leaf, expandedLeafId: null })
        return true
      })
    } catch (e) {
      await Promise.resolve(terminals.kill(handle)).catch(() => {})
      throw e
    }
    // -1: the original host's number for a pane that no window has numbered.
    return { split: { handle: p.public, tabId: p.parent, paneRuntimeId: -1, leafId: leaf }, frameSeq: b.version }
  }
  try {
    const live = new Set((await terminals.list()).filter(t => t.alive !== false).map(t => t.handle))
    for (const b of books()) change(b.key, current => remove(current, p => !live.has(p.handle)))
    // A tab with an agent is a seat of the same id. When the seat's state changes, so has the workspace.
    agents?.start({
      open: books().flatMap(b => b.panes).filter(p => p.agent).map(p => ({ id: p.parent, handle: p.handle })),
      changed: id => { for (const b of books()) if (b.panes.some(p => p.parent === id)) change(b.key, () => true) }
    })
  } catch (e) { db.close(); throw e }

  return {
    lookup, clock,
    list: ({ worktree }) => project(load(worktreeId(worktree))),
    subscribe: ({ worktree }, fn) => watch(worktreeId(worktree), fn),
    subscribeAll: fn => watch(undefined, fn),
    listAll: () => ({ snapshots: books().map(b => project(b)) }),
    split: splitPane,
    // Opening a workspace that has no tab, the page asks for its first terminal from two places at
    // once (seen in the real window: two identical calls 10 ms apart). A backend that takes a moment
    // to start a shell would give it two tabs, so the second caller gets the first one's tab.
    // `chat` is the host's own second argument, never part of a request: the chat's tab and the
    // terminal it speaks through appear in one change, so the page never draws one without the other.
    // `start`: which seat this one takes over from and what the person picked (core/agent/service.mjs).
    createTerminal(params, extra) {
      const key = worktreeId(params.worktree)
      const first = !params.agent && !params.title && !params.afterTabId && !load(key).panes.length
      if (!first) return createOne(params, extra)
      if (!opening.has(key)) opening.set(key, createOne(params, extra).finally(() => opening.delete(key)))
      return opening.get(key)
    },
    showChat: ({ worktree, ...chat }) => { change(worktreeId(worktree), b => putChat(b, chat)) },
    hideChat: ({ worktree, sessionId }) => { dropChat(worktreeId(worktree), chatTab(sessionId)) },
    // The name a workspace goes by has changed: say so to whoever shows its tabs.
    renamed: ({ worktree }) => { change(worktreeId(worktree), b => b.panes.length + (b.chats?.length ?? 0) > 0) },
    activate(params) {
      const b = change(worktreeId(params.worktree), b => {
        if (chatOf(b, params.tabId)) {
          if (b.active === params.tabId) return false
          b.active = params.tabId
          return true
        }
        const p = pick(b, params.tabId, params.leafId)
        if (!p) throw fault('tab_not_found')
        const leaf = params.leafId || params.tabId !== p.parent ? p.leaf : p.layout.activeLeafId
        if (b.active === p.parent && p.layout.activeLeafId === leaf) return false
        b.active = p.parent; arrange(b, p.parent, { ...p.layout, activeLeafId: leaf }); return true
      })
      return { ...project(b), frameSeq: b.version }
    },
    updatePaneLayout(params) {
      const b = change(worktreeId(params.worktree), b => {
        const p = pick(b, params.tabId)
        if (!p) throw fault('tab_not_found')
        const fields = ['root','activeLeafId','expandedLeafId','chatLeafId','ptyIdsByLeafId','splitRatios','titlesByLeafId','renamedLeafIds']
        const layout = { ...p.layout }
        for (const k of fields) if (Object.hasOwn(params,k)) layout[k] = structuredClone(params[k])
        // Drawn before a pane was added here: taking it would lose that pane from the screen.
        const drawn = new Set(leaves(layout.root))
        if (b.panes.some(x => x.parent === p.parent && !drawn.has(x.leaf) && !closing.has(x.public))) layout.root = p.layout.root
        arrange(b, p.parent, layout)
        return true
      })
      return { updated: true, frameSeq: b.version }
    },
    resolvePane({ worktreeId: selector, paneKey }) {
      const b = load(worktreeId(selector)), p = b.panes.find(p => p.parent + ':' + p.leaf === paneKey)
      return { terminal: p ? { handle: p.public, tabId: p.parent, leafId: p.leaf, ptyId: p.pty,
        connected: true, worktreeId: b.key, executionHostId: 'local', incarnationId: p.inc, hostPlatform: process.platform } : null }
    },
    // A tab id closes the tab with all its panes; a row's own id (`tab::leaf`), or a leafId, one pane.
    async closeTab({ worktree, tabId, leafId }) {
      const key = worktreeId(worktree), now = load(key), { panes } = now
      const chat = chatOf(now, tabId), p = pick(now, tabId, leafId)
      if (!chat && !p) throw fault('tab_not_found')
      const b = chat ? dropChat(key, tabId)
        : await closePanes(key, leafId || tabId !== p.parent ? [p] : panes.filter(x => x.parent === p.parent))
      return { closed: true, publicationEpoch: b.epoch, snapshotVersion: b.version, frameSeq: b.version }
    },
    async closeTerminal(terminal) {
      const { worktree } = lookup(terminal)
      await closePanes(worktree, load(worktree).panes.filter(p => p.public === terminal))
      return { close: { handle: terminal, closed: true } }
    },
    close() { watchers.clear(); db.close() }
  }
}
