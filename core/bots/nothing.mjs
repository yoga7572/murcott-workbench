import { RpcError } from '../rpc/host.mjs'

// What this host does not have, said in the shape the page reads: no work items, no background work,
// no connectors. Each answer is the page's own form of "nothing here", checked against the type or
// schema it is read with; a method whose empty form is not certain does not belong in this list.
export function nothing(bots) {
  const answers = {
    'bots.chatTree': { chats: [], workspaceChats: {} },
    'bots.activity': { activity: { workers: [], inProgress: [], completed: [], automations: [], waits: [] } },
    'bots.items.owner.list': { items: [], counts: {}, seenEventId: '' },
    'bots.chats.own': { chats: {} },
    'bots.upNext.unseen': { unseen: {} },
    'pairedServerAsks.list': { cards: [] },
    'bots.access.list': { ok: true, value: [] },
    'bots.slack.state': { ok: true, value: { state: 'not_created' } },
    'bots.linear.state': { ok: false, error: 'linear_off' },
    'bots.github.state': { ok: false, error: 'github_off' },
    'bots.telegram.state': { ok: false, error: 'telegram_off' },
    'bots.lark.state': { ok: false, error: 'lark_off' },
    'bots.discord.state': { ok: false, error: 'discord_off' },
    'bots.composio.status': { key: 'none', limit: null, added: false }
  }
  return {
    ...Object.fromEntries(Object.entries(answers).map(([name, answer]) => [name, () => structuredClone(answer)])),
    // The answer names the bot's own CLI, so this one has to know the bot. It does not look into that
    // CLI's configuration: the tools it lists are Murcott's, and there are none.
    'bots.tools.list'(p) {
      const bot = bots.list().find(b => b.id === p?.botId)
      if (!bot) throw new RpcError('bot_not_found', 'No such bot.')
      return { agent: bot.agent, own: [], inherited: [] }
    }
  }
}
