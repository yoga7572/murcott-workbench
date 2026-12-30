export function memberCaller(bots, rooms, seats) {
  return seat => {
    const home = bots.chats.botOf(seat)
    const member = bots.list().find(bot => bot.id === home)
    if (member) return { member, from: { kind: 'home' } }
    const session = seats?.sessionOf?.(seat)
    if (!session) return null
    for (const room of rooms.list()) {
      const match = [room, ...(room.threads ?? [])].flatMap(r => r.members).find(m => m.sessionId === session)
      const member = bots.list().find(bot => bot.id === match?.botId)
      if (member) return { member, from: { kind: 'group', id: room.id } }
    }
    return null
  }
}
export const memberEnv = door => (seat, worktree) => worktree?.startsWith('folder:') ? door.envOf(seat) : null
