import { RpcError } from '../rpc/host.mjs'
import { invalid } from './registry.mjs'

const present = s => s.state !== 'ended' && s.hookState !== 'ended' && s.fault !== 'terminal_gone'
// The page shows a host's own words only under this code, and only when they are a plain sentence.
const refuse = sentence => { throw new RpcError('invalid_argument', sentence) }

// A bot's one-to-one chat is a session with a fixed id, spoken through one seat: a tab in the bot's
// own folder running its CLI. `book` is the tab book and `driver` the seat driver; both are null on a
// host without a terminal backend, where no chat can be opened. `rescan` looks again for the CLIs that
// are installed: the host remembers what it found when it started, and the person may have added one.
export function createBotChats({ bots, book, driver, rescan = async () => {} }) {
  const opening = new Map()
  const workspace = bot => 'folder:' + bot.folderWorkspaceId

  async function openOne(botId) {
    const bot = bots.list().find(b => b.id === botId)
    if (!bot) throw new RpcError('bot_not_found', 'No such bot.')
    if (!book || !driver) refuse('This host has no terminal backend, so a bot cannot be started.')
    // Without this the terminal would start in the person's home folder instead.
    if (!bots.homes.pathOf(bot.folderWorkspaceId)) refuse('The folder of this bot is missing or was replaced.')
    const worktree = workspace(bot), { sessionId, seatId } = bots.chats.of(botId)
    const chat = { sessionId, title: bot.name, agent: bot.agent, pinned: true }
    // Both are asked: a tab just closed is gone from the book before its seat has been seen to end.
    if (seatId && driver.seats().some(s => s.id === seatId && present(s)) &&
        book.list({ worktree }).tabs.some(t => t.type === 'terminal' && t.parentTabId === seatId)) {
      book.showChat({ worktree, ...chat })
      return { sessionId }
    }
    const missing = e => { if (e?.code !== 'agent_not_installed') throw e }
    const start = () => book.createTerminal({ worktree, agent: bot.agent, title: bot.name, select: false }, { chat })
    const made = await start().catch(missing) ?? await rescan().then(start).catch(missing)
    if (!made) refuse(`The ${bot.agent} CLI is not installed. Install it and sign in, then open this bot again.`)
    const { tab } = made
    try { bots.chats.bind(botId, tab.parentTabId) }
    catch (e) {
      // The bot was deleted while its CLI was starting: nothing would ever lead back to these tabs.
      book.hideChat({ worktree, sessionId })
      await book.closeTab({ worktree, tabId: tab.parentTabId })
      throw e
    }
    return { sessionId }
  }

  return {
    // The page asks from several places at once, and again whenever the tab is not there.
    open(p) {
      const botId = p?.botId
      if (typeof botId !== 'string' || !botId.trim()) invalid('botId')
      if (!opening.has(botId)) opening.set(botId, openOne(botId).finally(() => opening.delete(botId)))
      return opening.get(botId)
    },
    update(p) {
      const bot = bots.update(p)
      if (Object.hasOwn(p.updates, 'name')) book?.renamed({ worktree: workspace(bot) })
      return bot
    },
    // Its chat goes with the bot. Its terminal is not ended here: the page closes a workspace's tabs itself.
    delete(p) {
      const bot = bots.list().find(b => b.id === p?.botId), done = bots.delete(p)
      if (bot?.chatSessionId) book?.hideChat({ worktree: workspace(bot), sessionId: bot.chatSessionId })
      return done
    },
    seatOf: bots.chats.seatOf,
    sessionOf: bots.chats.sessionOf
  }
}
