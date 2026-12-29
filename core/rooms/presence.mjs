// A named recipient, a tab, and a delivered reply are different facts. Only the
// host joins these ids. The window gets a target, never prompt text or CLI paths.
const states = new Set(['starting', 'idle', 'busy', 'permission', 'blocked', 'stuck'])

// A home and a room can have different terminals for the same agent. A read
// must not allocate a new conversation or wake an existing one.
export function homePresence({ bots, ...options }) {
  const read = roomPresence(options)
  return async botId => {
    const home = () => {
      const bot = bots.list().find(b => b.id === botId)
      return { folderWorkspaceId: bot?.folderWorkspaceId,
        members: bot?.chatSessionId ? [{ botId, sessionId: bot.chatSessionId }] : [] }
    }
    const before = home()
    if (!before.folderWorkspaceId) return null
    if (!before.members.length) return { botId, state: 'unstarted' }
    return (await read(home)).members[0] ?? null
  }
}

export function roomPresence({ seats, driver, tabs, workspace }) {
  return async room => {
    const group = room()
    const here = workspace(group.folderWorkspaceId)
    const unavailable = !driver || !tabs || !seats?.seatOf
    const active = new Map((driver?.seats() ?? []).map(s => [s.id, s]))
    const rows = await Promise.all(group.members.map(async ({ botId, sessionId }) => {
      const item = { botId, sessionId }
      if (unavailable) return { ...item, state: 'unavailable' }
      const id = seats.seatOf(sessionId)
      if (!id) return { ...item, state: 'unstarted' }
      const seat = active.get(id)
      if (!seat || seat.state === 'ended' || seat.fault === 'terminal_gone' || seat.hookState === 'ended')
        return { ...item, state: 'offline' }
      let pane
      try { pane = await tabs.memberPane(here, seat) }
      catch { return { ...item, state: 'unavailable' } }
      if (!pane || id !== seats.seatOf(sessionId)) return { ...item, state: 'offline' }
      const { model, effort, worktreeId, tabId, leafId } = pane
      const target = { worktreeId, tabId, leafId }
      return { ...item, state: states.has(seat.state) ? seat.state : 'unknown', target,
        ...(typeof model === 'string' && model && { model,
          ...(typeof effort === 'string' && effort && { effort }) }) }
    }))
    // The user might have removed a member or replaced the thread during inspection.
    const current = room()
    return { members: current.folderWorkspaceId === group.folderWorkspaceId
      ? rows.filter(row => current.members.some(m => m.botId === row.botId && m.sessionId === row.sessionId))
      : [] }
  }
}
