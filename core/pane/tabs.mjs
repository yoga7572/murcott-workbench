import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { stat } from 'node:fs/promises'
import { basename, isAbsolute } from 'node:path'
import { homedir } from 'node:os'
import { RpcError } from '../rpc/host.mjs'
import { createFolderAsks } from './folder-ask.mjs'
import { fitGroups, orderTabs, placeTab, splitGroup } from './groups.mjs'
import { fitLayout, leaves, splitLeaf } from './layout.mjs'
import { holdsCli, holdsWork, programsIn } from '../terminal/running.mjs'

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
// How many closed tabs of a workspace can be opened again.
const REMEMBERED = 10
// How a terminal that no tab leads to is named to the page.
const STRAY = 'stray:'
// A title the person gave: one line, and nothing when it is only blanks.
const given = title => typeof title === 'string' && title.replace(/\p{Cc}+/gu, ' ').trim().slice(0, 512) || null

export async function openTabBook({ path, terminals, resolveCwd = localCwd, ids = randomUUID, clock = Date.now, agents = null,
  folderAsks = createFolderAsks({ clock }), processes = async () => null, nameOf = () => null, launchDefaults = null, shell = () => null,
  projectRoot = () => null }) {
  const db = new DatabaseSync(path)
  let stopped = false
  const watchers = new Set()
  const opening = new Map()
  const previews = new Map()
  const previewIn = cwd => books().find(b => b.panes.some(p => p.preview && p.cwd === cwd))
  // Panes whose program is being ended. The page takes a pane away as it asks for this and saves its
  // layout at once; if the answer to that still named the pane, the page would draw it again, dead.
  const closing = new Set()
  // An automatic exit report must not discard the old slot mid-handoff. Explicit closes still win.
  const replacing = new Map()
  // Terminals that run and are not in the book yet: whoever empties the workspace waits for them.
  const starting = new Map()
  // Workspaces whose folder is being taken away: nothing new is started there meanwhile.
  const leaving = new Set()
  db.exec('CREATE TABLE IF NOT EXISTS pane_books (worktree TEXT PRIMARY KEY, state TEXT NOT NULL)')
  db.exec('CREATE TABLE IF NOT EXISTS pane_view (id INTEGER PRIMARY KEY CHECK (id=1), colors TEXT NOT NULL)')
  const load = key => {
    const row = db.prepare('SELECT state FROM pane_books WHERE worktree=?').get(key)
    return row ? JSON.parse(row.state) : { key, epoch: 'empty:0', version: 0, group: null, active: null, panes: [] }
  }
  const books = () => db.prepare('SELECT worktree FROM pane_books ORDER BY worktree').all().map(r => load(r.worktree))
  function working(b, p) {
    const agentStatus = agents?.status(p.parent, { tabId: p.parent, leafId: p.leaf, terminal: p.public, worktreeId: b.key })
    return agentStatus ? { agentStatus } : {}
  }
  const chatIds = b => (b.chats ?? []).map(c => chatTab(c.sessionId))
  const tabIds = b => [...new Set(b.panes.map(p => p.parent))]
  const grouped = b => fitGroups(b, chatIds(b), tabIds(b))
  const pinned = (b, id) => !!(b.props?.[id]?.isPinned || chatOf(b, id)?.pinned)
  // What the person picked for a tab, as the page wants it: a word that is absent is a thing not set.
  const looks = (b, id) => {
    const { color, isPinned, viewMode } = b.props?.[id] ?? {}
    return { ...(color ? { color } : {}), ...(isPinned ? { isPinned: true } : {}), ...(viewMode ? { viewMode } : {}) }
  }
  function project(b, { associations = true } = {}) {
    if (closing.size) {
      b = { ...b, panes: b.panes.map(p => ({ ...p })) }
      remove(b, p => closing.has(p.public))
    }
    // The person's own title first; then the workspace's name as it is now, where the host knows one.
    const name = nameOf(b.key)
    const chats = (b.chats ?? []).map(c => ({ type: 'agent-session', id: chatTab(c.sessionId), title: name || c.title,
      sessionId: c.sessionId, agent: c.agent, isActive: chatTab(c.sessionId) === b.active, ...looks(b, chatTab(c.sessionId)), ...(c.pinned ? { isPinned: true } : {}) }))
    const tabs = [...chats, ...b.panes.map(p => ({ type: 'terminal', id: p.parent + '::' + p.leaf, parentTabId: p.parent, leafId: p.leaf,
      title: p.custom || name || p.title, customTitle: p.custom, ptyId: p.pty, incarnationId: p.inc, ...looks(b, p.parent),
      parentLayout: structuredClone(p.layout), isActive: p.parent === b.active && p.leaf === p.layout.activeLeafId, status: 'ready', terminal: p.public,
      ...(p.projectShellFrom ? { projectShellFrom: p.projectShellFrom } : {}),
      ...(p.agent ? { launchAgent: p.agent, ...working(b, p) } : {}) }))]
    const selected = tabs.find(t => t.isActive), { groups, tree, group } = grouped(b)
    const out = { worktree: b.key, publicationEpoch: b.epoch, snapshotVersion: b.version,
      activeGroupId: selected ? group : null, activeTabId: selected?.id ?? null, activeTabType: selected?.type ?? null, tabs }
    if (tabs.length) {
      out.tabGroups = groups.map(g => ({ id: g.id, activeTabId: g.active, tabOrder: g.tabs }))
      out.tabGroupLayout = tree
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
        // Whatever was said about a tab goes with it.
        const there = new Set([...chatIds(b), ...tabIds(b)])
        if (b.props) b.props = Object.fromEntries(Object.entries(b.props).filter(([id]) => there.has(id)))
        if (b.groups) Object.assign(b, grouped(b))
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
  function retire(b, gone) {
    b.retired = [...(b.retired ?? []), ...gone.map(p => ({ parentTabId: p.parent, leafId: p.leaf, ptyId: p.pty,
      terminal: p.public, incarnationId: p.inc }))].slice(-RETIRED)
  }
  function remove(b, predicate) {
    const panes = b.panes.filter(p => !predicate(p))
    if (panes.length === b.panes.length) return false
    const gone = b.panes.filter(predicate)
    b.panes = panes
    retire(b, gone)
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
        leaf: p.leaf, ptyId: p.pty, incarnationId: p.inc, agent: p.agent ?? null,
        ...(p.projectClaude ? { projectClaude: true } : {}) }
    }
    throw fault('terminal_handle_stale')
  }
  // The tab a request names, by its own id or by the id of one of its rows.
  const tabOf = (b, tabId) => chatOf(b, tabId) ? tabId : pick(b, tabId)?.parent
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
  async function closePanes(key, panes, also = () => {}) {
    for (const p of panes) closing.add(p.public)
    const results = await Promise.allSettled(panes.map(async p => terminals.kill(p.handle)))
    for (const p of panes) closing.delete(p.public)
    const ended = panes.filter((_, i) => results[i].status === 'fulfilled')
    // One that would not end is shown again, so that is a change too.
    for (const p of ended) folderAsks.ended(p.handle)
    const b = change(key, b => {
      if (ended.length === panes.length) also(b)
      return remove(b, x => ended.some(p => p.public === x.public)) || ended.length < panes.length
    })
    // Only the pane the agent runs in is its seat; a shell split off beside it is not.
    for (const p of ended) if (p.agent) void agents?.left(p.parent)
    const failed = results.find(r => r.status === 'rejected')
    if (failed) throw failed.reason
    return b
  }
  const plainTitle = key => basename(key.split('::').at(-1)) || 'Terminal'
  // While `make` runs, the workspace has a terminal on its way.
  function begun(key, make) {
    if (leaving.has(key)) throw new RpcError('workspace_leaving', 'This workspace is being removed, so nothing new is started in it.')
    const under = starting.get(key) ?? new Set(), made = make()
    starting.set(key, under.add(made))
    const over = () => { under.delete(made); if (!under.size) starting.delete(key) }
    made.then(over, over)
    return made
  }
  // Terminals the backend still runs for a workspace of this book that no tab leads to: a stop that
  // failed, a host that went away in between. Null while one is starting, which looks just the same.
  async function strays(keys) {
    const known = new Map(books().map(b => [b.key, new Set(b.panes.map(p => p.handle))]))
    const all = await terminals.list()
    return all.filter(t => { const key = t.labels?.worktree
      return t.alive !== false && known.has(key) && (!keys || keys.has(key)) && !starting.has(key) && !known.get(key).has(t.handle) && !inBook(t.handle) })
  }
  const inBook = handle => books().some(b => b.panes.some(p => p.handle === handle))
  // Ends everything that runs for these workspaces, also what no tab shows. When one will not end this
  // fails and says so, so that nothing is taken away from under a program.
  async function empty(keys) {
    let ended = 0
    const failed = []
    for (const key of keys) {
      while (starting.has(key)) await Promise.allSettled(starting.get(key))
      const { panes } = load(key)
      if (panes.length) await closePanes(key, panes).then(() => { ended += panes.length }, e => { ended += panes.length - load(key).panes.length; failed.push(e) })
    }
    for (const t of await strays(new Set(keys))) await Promise.resolve(terminals.kill(t.handle)).then(() => { ended++ }, e => failed.push(e))
    if (failed.length) throw new RpcError('terminals_not_stopped', `A terminal in this workspace could not be stopped (${failed[0]?.message ?? failed[0]}), so nothing was removed.`)
    return ended
  }
  // What it takes to open a closed tab again. A bot's or a member's seat is not kept: its chat starts it.
  async function remember(key, b, p) {
    if (p.dispatch || p.preview) return
    if (p.agent && key.startsWith('folder:')) return
    const here = p.agent ? null : (await Promise.resolve(terminals.inspect?.(p.handle)).catch(() => null))?.foreground?.cwd
    const { groups } = grouped(b), group = groups.find(g => g.tabs.includes(p.parent))
    return { cwd: typeof here === 'string' && isAbsolute(here) ? here : p.cwd, title: p.custom, props: b.props?.[p.parent],
      group: group.id, index: group.tabs.indexOf(p.parent), ...(p.agent ? { agent: p.agent, seat: p.parent } : {}) }
  }
  async function closeShown(key, panes) {
    const now = load(key), whole = panes.length === now.panes.filter(p => p.parent === panes[0].parent).length
    // An explicit close wins even while remember() is determining the last directory.
    for (const p of panes) if (p.projectClaude) closing.add(p.public)
    const kept = whole ? await remember(key, now, panes.find(p => p.agent) ?? panes.find(p => p.leaf === p.layout.activeLeafId) ?? panes[0]) : null
    return closePanes(key, panes, b => { if (kept) b.closed = [...(b.closed ?? []), kept].slice(-REMEMBERED) })
  }
  async function reopen({ worktree }) {
    const key = worktreeId(worktree)
    let last
    change(key, b => { last = b.closed?.at(-1); if (last) b.closed = b.closed.slice(0, -1); return !!last })
    if (!last) return { reopened: false }
    const there = (await stat(last.cwd).catch(() => null))?.isDirectory()
    try {
      const { tab, frameSeq } = await begun(key, () => createOne({ worktree, title: last.title, ...(last.agent ? { agent: last.agent } : {}) }, {
        ...(there ? { cwd: last.cwd } : {}),
        // The person's own tab again (`remember` keeps no other), so the settings hold for it too.
        ...(last.seat ? { start: { ...launchDefaults?.(last.agent), after: last.seat } } : {}),
        then: (b, parent) => {
          if (last.props) b.props = { ...b.props, [parent]: last.props }
          const now = grouped(b)
          Object.assign(b, placeTab(now, parent, now.groups.find(g => g.id === last.group)?.id ?? now.group, last.index))
        } }))
      return { reopened: true, tabId: tab.parentTabId, frameSeq }
    } catch (e) { change(key, b => { b.closed = [...(b.closed ?? []), last].slice(-REMEMBERED); return true }); throw e }
  }
  function move({ worktree, tabId, targetGroupId, kind, tabOrder, index, splitDirection }) {
    const b = change(worktreeId(worktree), b => {
      const id = tabOf(b, tabId), now = grouped(b)
      if (!id) throw fault('tab_not_found')
      const target = now.groups.find(g => g.id === targetGroupId)
      if (kind === 'reorder') {
        // The page may know the group by a name of its own; the tab says which one is meant.
        const own = now.groups.find(g => g.tabs.includes(id)), order = Array.isArray(tabOrder) ? tabOrder.map(x => tabOf(b, x)).filter(Boolean) : []
        if ((target && target !== own) || !order.includes(id)) throw fault('invalid_tab_order')
        Object.assign(b, orderTabs(now, own.id, order))
      } else if (!target) throw fault('target_group_not_found')
      else if (kind === 'move-to-group') { Object.assign(b, placeTab(now, id, target.id, index)); b.active = id }
      else if (kind === 'split' && ['left', 'right', 'up', 'down'].includes(splitDirection)) {
        const split = splitGroup(now, id, target.id, splitDirection, ids())
        if (!split) throw new RpcError('invalid_tab_move', 'This is the only tab of its group, so there is nothing to split it from.')
        Object.assign(b, split); b.active = id
      } else throw fault('invalid_tab_move')
      return true
    })
    return { moved: true, frameSeq: b.version }
  }
  // One pane of a split tab becomes a tab of its own. The page names the new tab. The answer is a
  // refusal rather than an error where the page then puts the pane back.
  function movePane({ worktree, sourceTabId, targetTabId, leafId, targetGroupId, index }) {
    let no = null, moved
    const b = change(worktreeId(worktree), b => {
      const p = pick(b, sourceTabId, leafId), refuse = why => { no = why; return false }
      if (!p) return refuse('not_held')
      if (typeof targetTabId !== 'string' || !targetTabId || targetTabId.includes(':')) return refuse('invalid_request')
      if (tabOf(b, targetTabId)) return refuse('target_tab_exists')
      if (!b.panes.some(x => x !== p && x.parent === p.parent)) return refuse('last_pane')
      // The seat of an agent goes by the id of its tab (core/agent/service.mjs).
      if (p.agent) return refuse('agent_pane')
      const source = p.parent, now = grouped(b), home = now.groups.find(g => g.id === targetGroupId) ?? now.groups.find(g => g.tabs.includes(source))
      b.panes = b.panes.filter(x => x !== p)
      b.panes.splice(b.panes.findLastIndex(x => x.parent === source) + 1, 0, p)
      p.parent = targetTabId
      p.layout = { root: { type: 'leaf', leafId: p.leaf }, activeLeafId: p.leaf, expandedLeafId: null }
      arrange(b, targetTabId); arrange(b, source)
      const after = home.tabs.indexOf(source)
      Object.assign(b, placeTab(now, targetTabId, home.id, index ?? (after < 0 ? undefined : after + 1)))
      b.active = targetTabId
      moved = p
      return true
    })
    return no ? { status: 'refused', reason: no } : { status: 'moved', ptyId: moved.pty, frameSeq: b.version }
  }
  function describe({ worktree, tabId, color, isPinned, viewMode, customTitle }) {
    const b = change(worktreeId(worktree), b => {
      const id = tabOf(b, tabId), chat = chatOf(b, tabId)
      if (!id) throw fault('tab_not_found')
      if (chat && customTitle !== undefined) throw new RpcError('invalid_argument', 'A chat goes by the name of its bot. Rename the bot instead.')
      if (chat?.pinned && isPinned === false) throw new RpcError('invalid_argument', 'The chat of a bot stays pinned.')
      const props = { ...b.props?.[id], ...(color !== undefined ? { color } : {}), ...(isPinned !== undefined ? { isPinned } : {}),
        ...(viewMode !== undefined ? { viewMode } : {}) }
      const before = JSON.stringify([b.props?.[id] ?? {}, b.panes.map(p => p.custom)])
      if (customTitle !== undefined) entitle(b, id, customTitle)
      if (before === JSON.stringify([props, b.panes.map(p => p.custom)])) return false
      const turned = !!props.isPinned !== !!b.props?.[id]?.isPinned
      b.props = { ...b.props, [id]: props }
      // As the page draws it: the pinned ones stand first, and one that changes sides goes to the border.
      if (turned) {
        const now = grouped(b), home = now.groups.find(g => g.tabs.includes(id)), others = home.tabs.filter(x => x !== id)
        Object.assign(b, orderTabs(now, home.id, [...others.filter(x => pinned(b, x)), id, ...others.filter(x => !pinned(b, x))]))
      }
      return true
    })
    return { updated: true, frameSeq: b.version }
  }
  // A tab has one name, however many panes it has. Without the person's own it goes by the workspace again.
  const entitle = (b, parent, title) => { for (const p of b.panes) if (p.parent === parent) Object.assign(p, { custom: given(title), title: plainTitle(b.key) }) }
  function rename(terminal, title) {
    const { worktree, parent } = lookup(terminal)
    change(worktree, b => { const was = JSON.stringify(b.panes); entitle(b, parent, title); return was !== JSON.stringify(b.panes) })
    return { rename: { handle: terminal, tabId: parent, title: given(title) } }
  }
  // The page saw a terminal end and wants its pane gone. Only what is really over goes.
  async function settleEnded({ worktree, tabId, terminal }) {
    const key = worktreeId(worktree), p = load(key).panes.find(p => terminal ? p.public === terminal : p.parent === tabId)
    if (!p) throw fault('tab_not_found')
    const fact = await terminals.inspect(p.handle)
    if (fact?.alive === true) {
      return { closed: false, refused: true, refusalReason: 'live-host-pty', snapshotRepublished: true }
    }
    if (replacing.has(p.public)) {
      await replacing.get(p.public)
      const now = load(key)
      if (!now.panes.some(x => x.public === p.public))
        return { closed: true, publicationEpoch: now.epoch, snapshotVersion: now.version, frameSeq: now.version }
      // A kept terminal may be running again; this exit report was about the earlier observation.
      if ((await terminals.inspect(p.handle))?.alive === true)
        return { closed: false, refused: true, refusalReason: 'live-host-pty', snapshotRepublished: true }
    }
    folderAsks.ended(p.handle)
    const b = change(key, b => remove(b, x => x.public === p.public))
    if (p.agent) void agents?.left(p.parent)
    return { closed: true, publicationEpoch: b.epoch, snapshotVersion: b.version, frameSeq: b.version }
  }
  // Every running terminal of the person's workspaces, whether or not a tab leads to it.
  async function inventory(key) {
    const rows = books().filter(b => !key || b.key === key).flatMap(b => b.panes.map(p => ({ handle: p.handle, terminal: p.public, ptyId: p.pty,
      incarnationId: p.inc, worktree: b.key, parent: p.parent, leaf: p.leaf, cwd: p.cwd, title: p.custom || nameOf(b.key) || p.title, agent: p.agent ?? null })))
    const lost = (await strays(key ? new Set([key]) : null)).map(t => ({ handle: t.handle, terminal: STRAY + t.handle, ptyId: null, incarnationId: null,
      worktree: t.labels.worktree, parent: t.labels.parentTabId ?? '', leaf: t.labels.leafId ?? '', cwd: t.cwd, title: null, agent: null, stray: true }))
    return [...rows, ...lost]
  }
  const createAt = (key, parent, leaf, cwd) => async ({ labels, ...launch } = {}) => {
    const result = await terminals.create({ cwd, cols: 80, rows: 24, ...launch,
      labels: { worktree: key, parentTabId: parent, leafId: leaf, ...labels } })
    if (typeof result?.handle === 'string' && result.handle) folderAsks.opened(result.handle, cwd)
    return result
  }
  const plainShell = (create, labels) => {
    const argv = shell()
    return create({ ...(argv ? { argv } : {}), ...(labels ? { labels } : {}) })
  }
  const surface = (key, handle, cwd) => {
    if (typeof handle !== 'string' || !handle) throw fault('invalid_terminal_handle')
    return { pty: key + '@@' + ids(), inc: ids(), handle, public: 'term_' + ids(), cwd }
  }
  async function createOne(params, { chat, start, run, existing, preview, cwd: at, then, styled, earlier, guard, projectClaude } = {}) {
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
    const cwd = at ?? await resolveCwd(key), parent = ids(), leaf = ids()
    const create = createAt(key, parent, leaf, cwd)
    // Opened by the person without picking anything: the settings say how. Whoever gives `start` picks for itself.
    const picked = start ?? (agent ? launchDefaults?.(agent) : null)
    const { handle } = existing ? { handle: existing } : await (agent ? agents.launch({ ...picked, earlier, worktree: key, cwd, id: parent, agent, prompt: params.agentPrompt }, spec => { guard?.(); return create(spec) })
      : run ? create(run) : plainShell(create))
    const fresh = surface(key, handle, cwd)
    const p = { parent, leaf, ...fresh, ...(agent ? { agent } : {}), ...(existing ? { dispatch: true } : {}), ...(preview ? { preview: true } : {}),
      ...(projectClaude ? { projectClaude } : {}), title: plainTitle(key), custom: given(styled?.custom ?? params.title),
      layout: { root: { type: 'leaf', leafId: leaf }, activeLeafId: leaf, expandedLeafId: null, ptyIdsByLeafId: { [leaf]: fresh.pty } } }
    const b = change(key, b => {
      b.group ??= ids()
      if (chat) putChat(b, chat)
      if (styled?.props) (b.props ??= {})[parent] = { ...styled.props }
      const after = pick(b, params.afterTabId)
      b.panes.splice(after ? b.panes.findLastIndex(p => p.parent === after.parent) + 1
        : chatOf(b, params.afterTabId) ? 0 : b.panes.length, 0, p)
      if (b.groups) {
        const now = grouped(b), home = now.groups.find(g => g.id === params.targetGroupId) ??
          now.groups.find(g => g.tabs.includes(tabOf(b, params.afterTabId))) ?? now.groups.find(g => g.id === now.group)
        const at = home.tabs.indexOf(tabOf(b, params.afterTabId)), was = home.active
        Object.assign(b, placeTab(now, parent, home.id, at < 0 ? undefined : at + 1))
        if (b.active && params.select === false) b.groups.find(g => g.id === home.id).active = was
      }
      if (!b.active || params.select !== false) b.active = parent
      then?.(b, parent)
      return true
    })
    return { tab: project(b).tabs.find(t => t.parentTabId === parent),
      publicationEpoch: b.epoch, snapshotVersion: b.version, frameSeq: b.version }
  }
  // Only the + menu creates these panes. A clean end from the exact attached process
  // can leave a shell in its place. Never reuse the agent PTY, hooks or queued input.
  async function projectExited(meta, event) {
    if (!meta.projectClaude || event.reason !== 'ended' || event.signal != null ||
        !Number.isSafeInteger(event.exitCode) || event.exitCode < 0) return
    const { worktree: key, parent, leaf, terminal, handle, cwd } = meta
    const matches = b => b.panes.find(p => p.projectClaude && p.agent === 'claude' && !p.dispatch && !p.preview &&
      p.parent === parent && p.leaf === leaf && p.public === terminal && p.handle === handle && p.cwd === cwd &&
      p.pty === meta.ptyId && p.inc === meta.incarnationId)
    const eligible = () => !stopped && !closing.has(terminal) && !leaving.has(key) && projectRoot(key) === cwd
    if (replacing.has(terminal) || !eligible()) return
    const old = matches(load(key))
    if (!old) return
    const task = begun(key, async () => {
      const dir = await stat(cwd).catch(() => null)
      if (!dir?.isDirectory() || dir.dev !== old.projectClaude.dev || dir.ino !== old.projectClaude.ino) return
      const fact = await terminals.inspect(handle)
      // The backend may have retired the exact handle already. Unknown is not an exit.
      if (fact?.alive !== false || (fact.exit != null && fact.exit !== event.exitCode) || !eligible() || !matches(load(key))) return
      if (event.exitCode > 0) {
        // Keep this exact surface and its exit notice. The failed CLI no longer
        // occupies a seat, and no program is launched in its place.
        change(key, b => {
          const pane = matches(b)
          if (!pane) return false
          delete pane.agent
          delete pane.projectClaude
          return true
        })
        await agents?.left(parent)
        return
      }
      const { handle: fresh } = await plainShell(createAt(key, parent, leaf, cwd))
      if (!fresh || fresh === handle) return
      let kept = false
      try {
        if (!eligible()) return
        change(key, b => {
          const pane = matches(b)
          if (!pane) return false
          retire(b, [pane])
          // Retirement deltas can be dropped before the terminal view sees the new
          // tab. Keep the old public handle on this shell only, for an exact rebind.
          pane.projectShellFrom = pane.public
          Object.assign(pane, surface(key, fresh, cwd))
          delete pane.agent
          delete pane.projectClaude
          arrange(b, parent)
          return true
        })
        kept = load(key).panes.some(p => p.handle === fresh)
      } finally {
        if (!kept) {
          folderAsks.ended(fresh)
          await terminals.kill(fresh)
        }
      }
      if (kept) await agents?.left(parent)
    })
    replacing.set(terminal, task)
    try { await task } finally { replacing.delete(terminal) }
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
    const leaf = ids(), argv = shell()
    const { handle } = await createAt(key, from.parent, leaf, cwd)({ ...(argv ? { argv } : {}),
      cols: size?.cols ?? 80, rows: size?.rows ?? 24 })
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
      folderAsks.ended(handle)
      await Promise.resolve(terminals.kill(handle)).catch(() => {})
      throw e
    }
    // -1: the original host's number for a pane that no window has numbered.
    return { split: { handle: p.public, tabId: p.parent, paneRuntimeId: -1, leafId: leaf }, frameSeq: b.version }
  }
  // Another job than the CLI has the terminal the CLI was opened in.
  async function otherJob(p) {
    const fact = await Promise.resolve(terminals.inspect?.(p.handle)).catch(() => null), front = fact?.foreground
    return fact?.alive === true && !!front?.pid && front.pid !== fact.pid && holdsCli(fact, await processes()) === false &&
      holdsWork(fact, null, { agent: p.agent }) === true
  }
  async function tabHoldsWork(key, tabId, ended = null) {
    const panes = load(key).panes.filter(p => p.parent === tabId && p.public !== ended), list = await processes()
    const found = await Promise.all(panes.map(async p =>
      holdsWork(await Promise.resolve(terminals.inspect?.(p.handle)).catch(() => null), list, { agent: p.agent })))
    // Of a pane the person split off, "cannot be told" keeps the tab. The one the CLI was in goes as it
    // always did: some backends never say what runs.
    return found.includes(true) || (panes.length > 1 && found.some((f, i) => f === null && !panes[i].agent) || ended && found.includes(null) ? null : false)
  }
  // Host-only: a successor starts beside this tab. Only a fully closed predecessor gives up its
  // appearance and its slot. Another program in any split keeps the entire old tab intact.
  async function replacingTab(worktree, old, launch) {
    const key = worktreeId(worktree), panes = () => load(key).panes.filter(p => p.parent === old)
    const previous = panes()
    if (!old || !previous.length) return launch(null)
    // The pane whose CLI was ended here: it may take a moment to go, and holds nothing of the person's.
    let ended = null, release
    const done = new Promise(resolve => { release = resolve })
    for (const p of previous) replacing.set(p.public, done)
    try {
      return await launch({
        afterTabId: old,
        // Do not run two copies of an idle CLI on the same conversation when renewing it. Keep
        // the old slot until the successor is ready, even if the screen sees the terminal exit.
        async endIdleAgent(quiet) {
          const cli = panes().find(p => p.agent)
          if (cli && await otherJob(cli)) return false
          if (!quiet()) return false
          // Its own pane, whatever else runs in the tab: a program in another split only keeps the tab,
          // and what the CLI started itself (its MCP servers) goes with it.
          const agent = panes().find(p => p.agent)
          if (agent) { await terminals.kill(agent.handle); ended = agent.public }
          return true
        },
        // Given to the successor as it is made: a page keeps the looks a tab had when it first saw it.
        async looks() {
          if (await tabHoldsWork(key, old, ended) !== false) return undefined
          const b = load(key), from = pick(b, old)
          return from && { props: b.props?.[old], custom: from.custom }
        },
        async finish(next, styled) {
          // Also where it cannot be told: a tab is closed only when nothing of the person's is in it.
          if (await tabHoldsWork(key, old, ended) !== false) {
            // Two tabs must not look the same. What the person changed meanwhile is theirs.
            const now = load(key), same = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
            if (styled && pick(now, next)) change(key, b => {
              if (same(b.props?.[next], styled.props) && b.props) delete b.props[next]
              if (same(pick(b, next).custom, styled.custom)) entitle(b, next, styled.plain)
              return true
            })
            return true
          }
          const before = panes()
          if (!before.length || next === old || !pick(load(key), next)) return false
          const closed = await closePanes(key, before, b => {
            const from = pick(b, old), to = pick(b, next)
            if (!from || !to || b.panes.some(p => p.parent === old && !before.some(x => x.public === p.public))) return
            entitle(b, next, from.custom)
            if (b.props?.[old]) b.props[next] = { ...b.props[old] }
            const successors = b.panes.filter(p => p.parent === next)
            b.panes = b.panes.filter(p => p.parent !== next)
            b.panes.splice(b.panes.indexOf(from), 0, ...successors)
            for (const g of b.groups ?? []) {
              g.tabs = g.tabs.filter(id => id !== next).map(id => id === old ? next : id)
              if (g.active === old) g.active = next
            }
            if (b.active === old) b.active = next
          })
          return !!pick(closed, old)
        }
      })
    } finally {
      for (const p of previous) if (replacing.get(p.public) === done) replacing.delete(p.public)
      release()
    }
  }
  // Record the decision across *all* workspaces before any shell can start. A partial restart
  // otherwise looks like a healthy backend with a few missing terminals on the next open.
  function markRestart(all) {
    db.exec('BEGIN IMMEDIATE')
    try {
      const save = db.prepare('UPDATE pane_books SET state=? WHERE worktree=?')
      for (const b of all) if (b.panes.some(p => !p.restore)) {
        // Only the dispatch can establish its terminal. Never resurrect it as an unrelated shell.
        for (const p of b.panes) if (!p.dispatch && !p.preview) p.restore ??= ids()
        save.run(JSON.stringify(b), b.key)
      }
      db.exec('COMMIT')
    } catch (e) { db.exec('ROLLBACK'); throw e }
  }
  async function reconcile() {
    const rows = await terminals.list(), live = new Set(rows.filter(t => t.alive !== false).map(t => t.handle))
    const all = books()
    if (all.some(b => b.panes.length) && !all.some(b => b.panes.some(p => live.has(p.handle)))) markRestart(all)
    for (const b of all) {
      change(b.key, current => remove(current, p => !p.restore && !live.has(p.handle)))
      for (const p of b.panes.filter(p => p.restore)) {
        const match = list => list.find(t => t.alive !== false && t.labels?.paneRestore === p.restore &&
          t.labels.worktree === b.key && t.labels.parentTabId === p.parent && t.labels.leafId === p.leaf)
        let found = match(rows), cwd = found?.cwd ?? p.cwd
        if (!found) {
          try {
            if (!(await stat(cwd).catch(() => null))?.isDirectory()) cwd = await resolveCwd(b.key)
            found = await plainShell(createAt(b.key, p.parent, p.leaf, cwd), { paneRestore: p.restore })
            if (typeof found?.handle !== 'string' || !found.handle) throw fault('invalid_terminal_handle')
          } catch {
            // A failed reply is not proof that no terminal was created.
            found = match(await terminals.list())
            cwd = found?.cwd ?? cwd
          }
        }
        if (p.agent) await agents?.left(p.parent)
        change(b.key, current => {
          const old = current.panes.find(x => x.public === p.public)
          if (!found) return remove(current, x => x === old)
          retire(current, [old])
          Object.assign(old, surface(b.key, found.handle, cwd))
          delete old.restore; delete old.agent; delete old.projectClaude; delete old.projectShellFrom
          arrange(current, old.parent)
          return true
        })
      }
    }
  }
  try {
    const colors = db.prepare('SELECT colors FROM pane_view').get()
    // Before the first terminal of this run: a bot can be started before the page has said anything.
    if (colors) await terminals.setDisplay?.(JSON.parse(colors.colors))
    await reconcile()
    // A tab with an agent is a seat of the same id. When the seat's state changes, so has the workspace.
    agents?.start({
      open: books().flatMap(b => b.panes).filter(p => p.agent).map(p => ({ id: p.parent, handle: p.handle })),
      changed: id => { for (const b of books()) if (b.panes.some(p => p.parent === id)) change(b.key, () => true) }
    })
  } catch (e) { db.close(); throw e }

  return {
    lookup, clock, folderAsks, projectExited,
    // A room session owns a single CLI pane. A recycled terminal address, a second
    // leaf of the same tab, or a page moved to another workspace must not match.
    async memberPane(worktree, seat) {
      const { id, handle } = seat
      if (handle?.label !== id || !handle.address || !Number.isSafeInteger(handle.created)) return null
      const matches = () => load(worktree).panes.filter(p =>
        p.agent && p.parent === id && p.handle === handle.address + '@' + handle.created && !closing.has(p.public))
      const candidates = matches()
      if (candidates.length !== 1) return null
      const [p] = candidates
      const now = await terminals.inspect(p.handle)
      if (now?.alive !== true || !matches().some(current => current.inc === p.inc && current.leaf === p.leaf)) return null
      const status = working({ key: worktree }, p).agentStatus
      const model = status?.model, effort = status?.providerSession?.effort
      return { worktreeId: worktree, tabId: id, leafId: p.leaf, ...(model && { model }), ...(effort && { effort }) }
    },
    agentState(r, { refresh = false } = {}) {
      if (refresh && r.agent && agents?.seats?.collectSeatHooks(r.parent)) return 'waiting'
      return agents?.status(r.parent, { tabId: r.parent, leafId: r.leaf, terminal: r.terminal, worktreeId: r.worktree })?.state ?? null
    },
    list: ({ worktree }) => project(load(worktreeId(worktree))),
    subscribe: ({ worktree }, fn) => watch(worktreeId(worktree), fn),
    subscribeAll: fn => watch(undefined, fn),
    listAll: () => ({ snapshots: books().map(b => project(b)) }),
    split: async params => { const { worktree } = lookup(params.terminal); return begun(worktree, () => splitPane(params)) },
    replacingTab, inventory, move, movePane, rename, reopen, settleEnded, setProps: describe,
    // True when the terminals really have these colours now.
    async setColors(colors) {
      if (!terminals.setDisplay || await terminals.setDisplay(colors) !== true) return false
      db.prepare('INSERT OR REPLACE INTO pane_view(id,colors) VALUES (1,?)').run(JSON.stringify(colors))
      return true
    },
    stopAll: ({ worktree }) => empty([worktreeId(worktree)]),
    // For whoever takes folders away: everything that runs for them is ended, and nothing new starts until
    // `release` is called. `of`: a workspace's id, or { repoId } for all workspaces of a project.
    async vacate(of) {
      const keys = typeof of === 'string' ? [of] : [...new Set([...books().map(b => b.key), ...starting.keys()])].filter(key => key.startsWith(of.repoId + '::'))
      for (const key of keys) leaving.add(key)
      const release = () => { for (const key of keys) leaving.delete(key) }
      try { await empty(keys) } catch (e) { release(); throw e }
      return { release, forget: () => { for (const key of keys) if (load(key).closed) change(key, b => { delete b.closed; return true }) } }
    },
    // Opening a workspace that has no tab, the page asks for its first terminal from two places at
    // once (seen in the real window: two identical calls 10 ms apart). A backend that takes a moment
    // to start a shell would give it two tabs, so the second caller gets the first one's tab.
    // `chat` is the host's own second argument, never part of a request: the chat's tab and the
    // terminal it speaks through appear in one change, so the page never draws one without the other.
    // `run`: { argv, env } of a program of the host's own (a setup script) instead of a shell.
    // `start`: which seat this one takes over from and what the person picked (core/agent/service.mjs).
    async createTerminal(params, extra) {
      const key = worktreeId(params.worktree)
      const first = !params.agent && !params.title && !params.afterTabId && !load(key).panes.length
      if (!first) return begun(key, () => createOne(params, extra))
      if (!opening.has(key)) opening.set(key, begun(key, () => createOne(params, extra)).finally(() => opening.delete(key)))
      return opening.get(key)
    },
    hasPreview: cwd => previews.has(cwd) || !!previewIn(cwd),
    // A manual shell for the owner in a verified candidate checkout. Do not run a command for them.
    async openPreview({ worktree, cwd, title }) {
      const key = worktreeId(worktree)
      if (!cwd || !isAbsolute(cwd)) throw fault('invalid_worktree')
      if (previews.has(cwd)) return previews.get(cwd)
      const book = previewIn(cwd), old = book?.panes.find(p => p.preview && p.cwd === cwd)
      if (old) return { worktree: book.key, tabId: old.parent, leafId: old.leaf }
      const opened = begun(key, async () => {
        const { tab } = await createOne({ worktree: key, title }, { cwd, preview: true })
        return { worktree: key, tabId: tab.parentTabId, leafId: tab.leafId }
      }).finally(() => previews.delete(cwd))
      previews.set(cwd, opened)
      return opened
    },
    // Host-only: no request parameter can pick an existing terminal by its private handle.
    // createOne has no await before insertion on this path, so two clicks always share one tab.
    async openDispatch({ worktree, handle, cwd, title }) {
      const key = worktreeId(worktree)
      if (!handle || !cwd || !isAbsolute(cwd)) throw fault('invalid_terminal_handle')
      return begun(key, async () => {
        const open = load(key).panes.find(p => p.handle === handle)
        if (open) return { worktree: key, tabId: open.parent, leafId: open.leaf }
        const { tab } = await createOne({ worktree: key, title }, { existing: handle, cwd })
        return { worktree: key, tabId: tab.parentTabId, leafId: tab.leafId }
      })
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
    holdsWork: ({ worktree, tabId }) => tabHoldsWork(worktreeId(worktree), tabId),
    // What `vacate` would end in this workspace, by name: { names, complete }. Not `complete` when some terminal cannot be told.
    async programs({ worktree }) {
      const key = worktreeId(worktree), list = await processes()
      const handles = [...load(key).panes.map(p => p.handle), ...(await strays(new Set([key]))).map(t => t.handle)]
      const found = await Promise.all(handles.map(async h => programsIn(await Promise.resolve(terminals.inspect?.(h)).catch(() => null), list)))
      return { names: [...new Set(found.flatMap(names => names ?? []))].sort(), complete: !found.includes(null) && !starting.has(key) }
    },
    // A tab id closes the tab with all its panes; a row's own id (`tab::leaf`), or a leafId, one pane.
    async closeTab({ worktree, tabId, leafId }) {
      const key = worktreeId(worktree), now = load(key), { panes } = now
      const chat = chatOf(now, tabId), p = pick(now, tabId, leafId)
      if (!chat && !p) throw fault('tab_not_found')
      const b = chat ? dropChat(key, tabId)
        : await closeShown(key, leafId || tabId !== p.parent ? [p] : panes.filter(x => x.parent === p.parent))
      return { closed: true, publicationEpoch: b.epoch, snapshotVersion: b.version, frameSeq: b.version }
    },
    async closeTerminal(terminal) {
      if (terminal?.startsWith?.(STRAY)) {
        const stray = (await strays()).find(t => STRAY + t.handle === terminal)
        if (!stray) throw fault('terminal_handle_stale')
        await terminals.kill(stray.handle)
        return { close: { handle: terminal, closed: true, ptyKilled: true } }
      }
      const { worktree, parent } = lookup(terminal)
      await closeShown(worktree, load(worktree).panes.filter(p => p.public === terminal))
      return { close: { handle: terminal, tabId: parent, closed: true, ptyKilled: true } }
    },
    close() { stopped = true; folderAsks.close(); watchers.clear(); db.close() }
  }
}
