// What the host is made of besides recorded answers. A part is either real or absent: when one is
// not configured its methods stay with the stand-in layers, and the page shows its Demo data label.
import { appendFileSync, mkdtempSync, rmSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { CHAT_CAPABILITIES } from '../session/capabilities.mjs'
import { memberCaller, memberEnv } from '../member/caller.mjs'
import { openDoor } from '../member/door.mjs'
import { registerMemberItems } from '../items/member.mjs'
import { createClientEvents } from './client-events.mjs'

// The page's id for a workspace that is a plain folder (a bot's home, a room's home).
const HOME = 'folder:'
const namesHome = params => /"(?:id:)?folder:[^"]/.test(JSON.stringify(params ?? null))
// No terminal backend: no member can be started. The turn fails with the reason, it does not wait.
const noSeats = { subscribe: () => () => {}, cancel() {}, enqueue() { throw Error('no seat') },
  ensure() { throw Object.assign(Error('This host has no terminal backend, so a room member cannot be started.'), { code: 'no_terminal_backend' }) } }

export async function assemble(host, { stateDir, demo = false, env = process.env, beginMs } = {}) {
  const closing = []
  const file = name => stateDir ? path.join(stateDir, name) : ':memory:'
  const events = createClientEvents()
  events.register(host)

  // What the person set. Other parts read it from `settings`, a page through its methods.
  let settings = null, settingsCapabilities = [], said = null, earlier = null
  if (!demo) {
    const { openSettings } = await import('../settings/store.mjs')
    const { registerSettingsRpc, SETTINGS_CAPABILITIES } = await import('../settings/rpc.mjs')
    settings = openSettings({ path: file('settings.sqlite'), env, emit: event => {
      if (earlier && event.keys?.includes('aiVaultCodexHome')) {
        earlier.selectCodexHome(settings.get().aiVaultCodexHome)
        said?.selectCodexHome(earlier.codexHome,earlier.codexSelected)
      } else if (event.keys?.includes('aiVaultSearch')) said?.reset()
      events.emit(event)
    } })
    registerSettingsRpc(host, settings)
    settingsCapabilities = SETTINGS_CAPABILITIES
    closing.push(() => settings.close())
  }
  // The colours of the terminals: files of ours, and the person's own in the state folder.
  const { ownThemes, registerThemesRpc } = await import('../settings/themes.mjs')
  registerThemesRpc(host, { own: ownThemes(stateDir) })

  // Bots and group chat rooms: who exists, what was said, and a folder for each. Kept in the state
  // folder, so without one they stay absent. A bot here is a name and a kind of CLI; nothing is
  // started for it until it is spoken to in a room (further down, once the terminals are known).
  let door, caller = () => null
  const memberOff = error => {
    door = null
    console.error('murcott member: off, ' + String(error?.message ?? error).replace(/\s+/g, ' '))
  }
  let tabs = null, bots = null, items = null, rooms = null, chatting = false, projects = null, fileCapabilities = []
  if (!demo && stateDir) {
    const { createBots } = await import('../bots/registry.mjs')
    bots = createBots({ db: file('bots.sqlite'), homesRoot: path.join(path.resolve(stateDir), 'bots'),
      // Where the person wants the folders of bots and rooms. A CLI that asks whether to trust a folder
      // also trusts what is inside it, so one place they chose needs one answer.
      wantedRoot: env.MURCOTT_BOTS_HOME || null,
      log: text => console.error('murcott bots: ' + text),
      emit: event => events.emit(event), clock: Date.now, ids: randomUUID,
      inUse: id => rooms?.list().some(room => room.members.some(member => member.botId === id)) ?? false })
    const { openItems } = await import('../items/service.mjs')
    items = openItems({ path: file('bot-items.sqlite'), bots, emit: event => events.emit(event) })
    closing.push(() => items.dispose())
    if (env.MURCOTT_LINKED_ITEMS === '1' && process.send && items.available) {
      const { linkedItems } = await import('../items/linked.mjs')
      closing.push(linkedItems(items, bots, process))
    }
    try {
      door = openDoor({ dir: file('member'), caller: seat => caller(seat) })
      registerMemberItems(door, items)
    } catch (error) { memberOff(error) }
  }
  // Projects and git worktrees are the user's own unless the example ones were asked for. The folder
  // of a bot or a room is a workspace too: its files can be read and written, and git stays inside it.
  if (!demo) {
    const { registerRepoRpc } = await import('../repo/rpc.mjs')
    projects = registerRepoRpc(host, { db: file('repo.sqlite'), events, workspaces: settings.workspaces, launchDefaults: settings.launchDefaults, folderOf: id => bots?.homes.pathOf(id) ?? null,
      localWindow: true, dropsDir: stateDir ? file('dropped') : null,
      folderWorkspaces: () => [...(bots?.list() ?? []), ...(rooms?.list() ?? [])].flatMap(row => {
        const key = row.folderWorkspaceId, root = key && bots?.homes.pathOf(key)
        return root ? [{ id: HOME + key, root }] : []
      }),
      otherGroups: () => bots?.groups() ?? [],
      // The terminals come further down; without a backend nothing runs that would have to end.
      vacate: async of => tabs ? tabs.vacate(of) : { release() {}, forget() {} },
      programs: async id => tabs ? tabs.programs({ worktree: id }) : { names: [], complete: true } })
    fileCapabilities = [...(await import('../repo/write.mjs')).FILE_CAPABILITIES, ...(await import('../repo/actions.mjs')).GIT_CAPABILITIES]
    closing.push(() => projects.close())
    // Finder, the person's editor, and the app a file belongs to: the files are on this computer.
    const { createOpener, registerDeskRpc } = await import('../desk/open.mjs')
    registerDeskRpc(host, createOpener({ env }))
    // What is not real yet answers such a request with nothing, never with the example project's files.
    host.standIn((_method, params) => !projects.names(params) && !namesHome(params))
  }
  // A terminal opened in a bot's or a room's folder starts there.
  const { localCwd } = await import('../pane/tabs.mjs')
  const resolveCwd = async key => (key.startsWith(HOME) && bots?.homes.pathOf(key.slice(HOME.length))) || localCwd(key)

  // Terminals: MURCOTT_TERMINALS=echo is the in-process stand-in for looking at the panes;
  // MURCOTT_TERM (the murcott-term executable) with MURCOTT_CORE_SOCKET is the real backend.
  let terminals = null, agents = null, unavailable = null, resume = null, coreSocket = null
  if (env.MURCOTT_TERMINALS === 'echo') {
    terminals = (await import('../pane/echo-terminals.mjs')).createEchoTerminals()
  } else if (env.MURCOTT_TERM && (env.MURCOTT_CORE_SOCKET || env.MURCOTT_CORE_BIN)) {
    // MURCOTT_CORE_BIN: the host finds, or starts, the backend of its own session and leaves it
    // running when it goes. Opt-in, because the first start puts a lasting program in the person's
    // account. When that fails there are no terminals, and the reason is kept for the page to show.
    let socket = env.MURCOTT_CORE_SOCKET
    if (!socket) {
      const { ensureCore } = await import('../terminal/core-process.mjs')
      try { socket = (await ensureCore({ bin: env.MURCOTT_CORE_BIN, session: env.MURCOTT_CORE_SESSION || 'murcott', env })).socket }
      catch (error) { unavailable = { kind: error.kind ?? 'core_failed', message: String(error.message ?? error) }; console.error('murcott terminals: ' + unavailable.message) }
    }
    if (socket) {
      coreSocket = socket
      const { openTerminals } = await import('../terminal/attach.mjs')
      const { personsOwn } = await import('../terminal/without.mjs')
      terminals = openTerminals({ socket, bridge: env.MURCOTT_TERM, ...personsOwn(env) })
      agents = await realAgents(host, { stateDir, db: file('seat.sqlite'), env: { ...env, MURCOTT_CORE_SOCKET: socket }, closing, beginMs,
        memberEnv: (seat, worktree) => door && memberEnv(door)(seat, worktree), roomReady: row => rooms?.beforePaste(row) })
    }
  }
  if (terminals && env.MURCOTT_TRACE) terminals = traced(terminals, env.MURCOTT_TRACE)
  if (terminals) {
    const { openTabBook } = await import('../pane/tabs.mjs')
    const { registerPaneRpc } = await import('../pane/rpc.mjs')
    const { processes } = await import('../terminal/running.mjs')
    tabs = await openTabBook({ path: file('pane.sqlite'), terminals, agents, processes, resolveCwd, launchDefaults: settings?.launchDefaults, shell: settings?.shell,
      projectRoot: key => projects?.registeredPlaces().find(place => place.id === key)?.root,
      nameOf: key => key.startsWith(HOME) ? bots?.homes.nameOf(key.slice(HOME.length)) ?? null : null })
    if (env.MURCOTT_TRACE) tabs = { ...tabs, ...traced({ createTerminal: tabs.createTerminal }, env.MURCOTT_TRACE) }
    const { projectCodexLauncher, projectCodexCapability } = await import('../pane/project-codex.mjs')
    const projectTerminal = coreSocket && projects
      ? projectCodexLauncher({ env, tabs, places: projects.registeredPlaces }) : null
    if (projectTerminal) fileCapabilities.push(projectCodexCapability)
    const { projectClaudeLauncher } = await import('../pane/project-claude.mjs')
    const createAgent = coreSocket && agents && projects
      ? projectClaudeLauncher({ tabs, places: projects.registeredPlaces }) : null
    registerPaneRpc(host, { tabs, terminals, processes, projectTerminal, createAgent, ensure: agents && projects ? p => resume.ensure(p) : null })
    closing.push(() => tabs.close())
    const book = tabs
    // A new workspace opens its first terminals itself: the agent or a shell, and the setup script.
    const { terminalForeground, TERMINAL_PATH_CAPABILITIES } = await import('../repo/terminal-path.mjs')
    // Only the real local terminal gives this window OS-user authority. Do not promote an echo or unavailable backend.
    const localWindow = !demo && env.MURCOTT_TERMINALS !== 'echo'
    projects?.useTerminals((params, extra) => book.createTerminal(params, extra), terminalForeground(book, terminals), localWindow)
    if (projects && localWindow) fileCapabilities.push(...TERMINAL_PATH_CAPABILITIES)
  } else if (!demo) {
    const { registerNoTerminals } = await import('../pane/unbuilt.mjs')
    registerNoTerminals((name, answer) => host.method(name, answer), unavailable?.message)
  }
  // A CLI is started in a terminal of the real backend only: without one, none can be used here.
  if (!demo && !agents) (await import('../agent/rpc.mjs')).registerAgentRpc(host, { installed: () => [], refresh: async () => [] })

  if (projects) {
    const { openEarlier } = await import('../agent/earlier.mjs')
    earlier = openEarlier({ places: projects.registeredPlaces, held: () => agents?.heldSessions() ?? new Set(),
      env, selectedHome:settings.get().aiVaultCodexHome })
    const { openSaid } = await import('../agent/said-host.mjs')
    said = openSaid({ config:earlier.config, codexHome:earlier.codexHome, codexSelected:earlier.codexSelected,
      places:() => projects.registeredPlaces().map(p => ({ ...p, ...projects.placeOf(p.id) })),
      policy:() => {
        const saved = settings.get().aiVaultSearch
        return {enabled:saved?.enabled === true, historyDays:saved?.historyDays ?? null}
      } })
    host.method('aiVault.searchSessions', p => said.search(p))
    host.method('aiVault.searchStatus', () => said.status())
    host.method('aiVault.listSessions', p => earlier.list(p ?? {}))
    host.method('aiVault.prepareSessionResume', p => earlier.prepare(p ?? {}))
    if (tabs && agents) {
      const { openEarlierResume } = await import('../agent/earlier-resume.mjs')
      const { processes } = await import('../terminal/running.mjs')
      resume = openEarlierResume({ history: earlier, tabs, agents, processes })
    }
  }

  // Pictures and files put into a chat, and a CLI tab read as a chat from the file its CLI writes.
  const attachments = !demo && stateDir ? (await import('../session/attachments.mjs')).openAttachments(stateDir) : null
  if (attachments) { attachments.register(host); closing.push(() => attachments.close()) }
  if (agents || earlier) {
    const nativeChat = (await import('../session/native-chat.mjs')).createNativeChat({ driver: agents?.seats ?? {seats:() => []}, attachments, codex:earlier?.codexConversation })
    nativeChat.register(host)
    closing.push(() => nativeChat.close())
  }
  if (!demo) {
    const { registerMemoryRpc } = await import('../desk/memory.mjs')
    registerMemoryRpc(host, {
      terminals: async () => !tabs ? [] : Promise.all((await tabs.inventory()).map(async row =>
        ({ ...row, ptyId: row.ptyId ?? row.terminal, pid: (await terminals.inspect(row.handle).catch(() => null))?.pid ?? null }))),
      placeOf: key => {
        if (!key.startsWith(HOME)) return projects.placeOf(key)
        const id = key.slice(HOME.length), name = bots?.homes.nameOf(id) ?? null
        return { name, repoId: 'folder-workspace:' + id, repoName: name }
      } })
  }
  if (!demo) (await import('../session/abilities.mjs')).registerAbilities(host, { agents, pictures: !!attachments })

  // A room member is a tab in the room's folder running that member's CLI, the person's own. What is
  // said to it in the room is typed into that terminal; what the CLI says at the end of its turn goes
  // back to the room. Without a real terminal backend nobody can be started, and the room says so.
  let tasks = null, taskCapabilities = []
  if (bots) {
    const { registerBotsRpc } = await import('../bots/rpc.mjs')
    const { createRoomService } = await import('../rooms/service.mjs')
    const { registerRoomRpc } = await import('../rooms/rpc.mjs')
    const lib = await import('../rooms/lib/rooms-lib.generated.mjs')
    let made
    let seats = noSeats
    if (agents && tabs) {
      const { createRoomSeats } = await import('../rooms/seats.mjs')
      const book = tabs
      seats = createRoomSeats({ db: file('room-seats.sqlite'), driver: agents.seats, roster: bots.roster, clock: Date.now,
        placeOf: id => {
          const home = made?.list().find(room => room.id === id)?.folderWorkspaceId
          return home && bots.homes.pathOf(home) ? HOME + home : null
        },
        // As in the bot's own chat: what was picked for it, and the conversation this member had here.
        openSeat: async ({ workspace, agent, title, botId, after, project }) => {
          const { launch, permissionMode } = bots.list().find(b => b.id === botId) ?? {}
          const shared = project && { args: ['--add-dir', project.root] }
          return (await book.createTerminal({ worktree: workspace, agent, title, select: false },
            { start: { after, launch, permissionMode, ...shared }, guard: project?.guard })).tab.parentTabId
        } })
    }
    const projectSource = coreSocket && agents && projects && stateDir && !demo ? {
      home: env.HOME || homedir(),
      places: () => projects.registeredPlaces().map(p => {
        const place = projects.placeOf(p.id)
        return { ...p, repoId: place.repoId, name: place.repoName || place.name }
      }),
      rulings: id => tasks.roomRulings(id)
    } : null
    made = createRoomService({ lib, db: file('rooms.sqlite'), roster: bots.roster, homes: bots.homes, seats,
      projectSource,
      emit: event => events.emit(event), clock: Date.now, ids: randomUUID })
    await made.ready
    // What a CLI said while the host was away, or said before the room had written it down.
    await seats.replay?.().catch(error => console.error('murcott rooms: ' + String(error?.message ?? error)))
    // The room service keeps the folder's id but leaves the folder to the host.
    const forget = made.delete
    made.delete = async id => {
      const home = made.list().find(room => room.id === id)?.folderWorkspaceId
      const done = await forget(id)
      if (home) bots.homes.remove(home)
      return done
    }
    rooms = made
    caller = memberCaller(bots, rooms, seats)
    // A bot's own chat: one session with a fixed id, spoken through a tab in the bot's folder that runs
    // its CLI. The chat page reads that session; the terminal tab next to it is where the person acts.
    const { createBotChats } = await import('../bots/chats.mjs')
    let sessions = null
    const chats = createBotChats({ bots, book: tabs, driver: agents?.seats ?? null, rescan: () => agents?.refresh(),
      modelResume: agents?.modelResume,
      renewed: e => sessions?.renewed(e) })
    const all = bots
    if (agents) {
      // What each seat's CLI reported, told as the session the chat page and the room's member rows read.
      // Nothing is sent to a model from here, and an answer is given to a CLI only when the person pressed it.
      const { createSessions } = await import('../session/journal.mjs')
      const { registerSessionRpc } = await import('../session/rpc.mjs')
      const memberOf = id => {
        for (const room of made.list()) {
          const member = [room, ...(room.threads ?? [])]
            .flatMap(r => r.members).find(m => m.sessionId === id)
          const bot = member && all.list().find(b => b.id === member.botId)
          if (member) return { workspaceId: HOME + room.folderWorkspaceId, agent: bot?.agent, launch: bot?.launch, permissionMode: bot?.permissionMode ?? null }
        }
        return null
      }
      sessions = createSessions({ db: file('session.sqlite'), driver: agents.seats, attachments,
        seatOf: id => chats.seatOf(id) ?? seats.seatOf?.(id) ?? null,
        sessionOf: id => chats.sessionOf(id) ?? seats.sessionOf?.(id) ?? null,
        chatOf: chats.chatOf,
        permissionOf: id => {
          const own = chats.permissionOf(id), member = own ? null : memberOf(id)
          return own ?? (member && { mode: member.permissionMode, why: '群組成員的許可模式跟著它自己的聊天設定，請到那位成員的聊天裡變更。' })
        },
        describeSession: id => {
          const bot = all.list().find(b => b.chatSessionId === id)
          return bot ? { workspaceId: HOME + bot.folderWorkspaceId, agent: bot.agent, launch: bot.launch } : memberOf(id)
        } })
      registerSessionRpc(host, sessions)
      chatting = true
      // The side lists read a seat's state off its tab. When a usage limit resets stands only in the CLI's
      // file, which the chat reads, a moment after the hook.
      agents.failures(sessions.stopOf)
      agents.startsAgain(sessions.startsAgain)
      sessions.subscribeStatus({}, ({ type, session }) => {
        const seat = type === 'status' && (chats.seatOf(session.sessionId) ?? seats.seatOf?.(session.sessionId))
        if (seat) agents.look(seat)
      })
      // Which seat speaks for a session changes when a chat is opened or a member is started. What the
      // old seat reported is written down first; what the new one reports is read once it is known.
      const told = fn => async (...args) => {
        sessions.sync()
        try { return await fn(...args) } finally { sessions.sync() }
      }
      chats.open = told(chats.open)
      if (seats !== noSeats) seats.ensure = told(seats.ensure)
      sessions.sync()
    }
    const { roomPresence, homePresence } = await import('../rooms/presence.mjs')
    const presence = { driver: agents?.seats, tabs, workspace: id => HOME + id }
    registerBotsRpc(host, bots, { chats, items, groups: projects?.groups ?? bots.groups, presence: homePresence({ bots, seats: chats, ...presence }) })
    registerRoomRpc(host, rooms, roomPresence({ seats, ...presence }))
    // In this order, and before the tabs and the seats they stand on (the closers run last to first).
    closing.push(async () => {
      try { sessions?.close(); await made.close(); await seats.close?.() } finally { all.close() }
    })
  }
  if (projects && stateDir) {
    const { openTasks } = await import('../tasks/engine.mjs')
    const { registerTasksRpc, TASK_CAPABILITIES } = await import('../tasks/rpc.mjs')
    const { findPrograms } = await import('../agent/cli.mjs')
    tasks = await openTasks({ dir: path.resolve(stateDir, 'tasks'), project: projects.project,
      programs: () => findPrograms({ env }), socket: coreSocket, hasPreview: tabs?.hasPreview,
      backend: coreSocket && (await import('../terminal/herdr.mjs')).open({ socket: coreSocket }),
      emit: event => events.emit(event) })
    registerTasksRpc(host, tasks, { tabs })
    if (process.send && env.MURCOTT_DESKTOP_BOARDS === '1') {
      const { attachBoards } = await import('../board/service.mjs')
      closing.push(attachBoards({ peer: process, env, file: file('boards.json'), places: projects.registeredPlaces,
        backend: coreSocket ? (await import('../terminal/herdr.mjs')).open({ socket: coreSocket }) : null }))
    }
    taskCapabilities = TASK_CAPABILITIES
  }
  // The page asks a host what it can do before it offers some things (a bot can only be made on a
  // host that says it keeps bots). Only what is really here is named. A bot can be chatted with only
  // where its CLI can be started and what that CLI reports can be read back, so the two the page asks
  // for before it offers an agent for a new bot, and lists bots at the side, come with the terminal backend.
  const capabilities = [...(resume ? ['agent-session.host-authority.v1'] : []), ...(earlier ? ['aiVault.v1'] : []), ...settingsCapabilities, ...fileCapabilities, ...(tabs ? ['session-tabs.move-pane-to-new-tab.v1'] : []),
    ...(projects ? ['projectGroup.root-project-order.v1', 'worktree.archive-failure-blocking.v1',
    ...(tabs ? ['worktree.run-approved-setup.v1'] : []),
    // An agent is started together with its workspace, by what was picked and never by a command line.
    ...(agents ? ['worktree.create-agent-options.v1', 'agent.launch.v2'] : [])] : []),
    ...(items?.answer ? ['bots.item-comment-question-id.v1'] : []),
    ...taskCapabilities, ...(bots ? ['bots.create.v1', 'bots.groups.v1',
    ...(chatting ? CHAT_CAPABILITIES : [])] : [])]
  // First of all: nothing the person asked git for may land after the window has gone.
  const stopGit = async () => { await Promise.all([door?.stop(), tasks?.close(), projects?.stopGit()]) }
  closing.push(stopGit)
  if (!demo) {
    const { registerOwn, saysNothing } = await import('./absent.mjs')
    registerOwn(host, { capabilities })
    host.empty(saysNothing)
  }
  const pages = projects && settings && stateDir && !demo
    ? (await import('../project-links/window-pages.mjs')).projectPages({ project:projects.project, settings }) : null
  try { await door?.start() }
  catch (error) { memberOff(error) }
  return { pages, events, terminals, terminalsUnavailable: unavailable, seats: agents?.seats ?? null, capabilities, stopGit, async close() {
    await door?.stop()
    await said?.close()
    earlier?.close()
    for (const f of closing.reverse()) {
      try { await f() } catch (error) { console.error('murcott close: ' + String(error?.message ?? error)) }
    }
  } }
}

// Agents in panes need a real program in a real terminal, so they come with that backend only.
async function realAgents(host, { stateDir, db, env, closing, beginMs, roomReady, memberEnv }) {
  const { openAgents } = await import('../agent/service.mjs')
  const { findAgents } = await import('../agent/cli.mjs')
  const { registerAgentRpc } = await import('../agent/rpc.mjs')
  const { open } = await import('../terminal/herdr.mjs')
  const { processes } = await import('../terminal/running.mjs')
  let dir = stateDir && path.join(path.resolve(stateDir), 'agent')
  if (!dir) {
    dir = mkdtempSync(path.join(tmpdir(), 'murcott-agent-'))
    // The host process also ends without closing anything (core/rpc/main.mjs).
    const clean = () => rmSync(dir, { recursive: true, force: true })
    process.once('exit', clean)
    closing.push(() => { process.off('exit', clean); clean() })
  }
  const agents = openAgents({ dir, db, beginMs, roomReady, memberEnv, terminal: open({ socket: env.MURCOTT_CORE_SOCKET }), find: () => findAgents({ env }), processes })
  closing.push(() => agents.close())
  registerAgentRpc(host, agents)
  return agents
}

// MURCOTT_TRACE=<file>: when each call to the terminal backend started, how long it took, how it ended.
function traced(terminals, file) {
  const t0 = Date.now(), note = row => appendFileSync(file, JSON.stringify({ ms: Date.now() - t0, ...row }) + '\n')
  return Object.fromEntries(Object.entries(terminals).map(([name, fn]) => [name, async (...args) => {
    const began = Date.now()
    // Long enough for a whole command line. Variables only by name: a person's own may be keys.
    note({ call: name, args: JSON.stringify(args, (key, value) => key === 'env' && value && typeof value === 'object' ? Object.keys(value) : value).slice(0, 4000) })
    try {
      const result = await fn(...args)
      note({ done: name, took: Date.now() - began, result: name === 'attach' ? 'stream' : JSON.stringify(result ?? null).slice(0, 200) })
      return result
    } catch (error) {
      note({ failed: name, took: Date.now() - began, error: String(error?.message ?? error), kind: error?.kind ?? error?.code })
      throw error
    }
  }]))
}
