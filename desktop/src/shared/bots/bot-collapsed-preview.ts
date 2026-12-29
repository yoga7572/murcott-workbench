import type { WorktreeStatus } from '../worktree/row-display/worktree-status-rollup'
import { rollUpBotStatus } from './bot-sidebar-workspaces'

const ISSUES = ['failed', 'limited', 'unconfirmed'] as const
type BotPreviewIssue = (typeof ISSUES)[number]

export type BotPreviewFacts = {
  status: WorktreeStatus
  unread: boolean
  paused: boolean
  attention?: boolean
  issue?: BotPreviewIssue
}
export type BotPreviewSignal = 'attention' | BotPreviewIssue | 'unread' | 'working' | null

function issueOf(bot: BotPreviewFacts): BotPreviewIssue | undefined {
  return bot.issue ?? ISSUES.find((issue) => issue === bot.status)
}

export function botPreviewSignal(bot: BotPreviewFacts): BotPreviewSignal {
  if (bot.attention || bot.status === 'permission') {
    return 'attention'
  }
  const issue = issueOf(bot)
  if (issue) {
    return issue
  }
  if (bot.unread) {
    return 'unread'
  }
  return bot.status === 'working' || bot.status === 'monitoring' ? 'working' : null
}

const PRIORITY = { attention: 0, failed: 1, limited: 1, unconfirmed: 1, unread: 2, working: 3 }

/** The folded faces and Agent Activity put live asks ahead of stopped turns. */
export function botPreviewSignalPriority(signal: BotPreviewSignal): number {
  return signal === null ? 4 : PRIORITY[signal]
}

/** The collapsed preview ranks bots by signal alone; ties retain the host's saved order. */
export function rankBotsForPreview<T extends BotPreviewFacts>(bots: readonly T[]): T[] {
  return bots
    .map((bot, index) => ({
      bot,
      index,
      priority: botPreviewSignalPriority(botPreviewSignal(bot))
    }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .map(({ bot }) => bot)
}

export function summarizeBotPreview(bots: readonly BotPreviewFacts[]) {
  return {
    total: bots.length,
    attention: bots.filter((bot) => botPreviewSignal(bot) === 'attention').length,
    failed: bots.filter((bot) => {
      const issue = issueOf(bot)
      return issue === 'failed' || issue === 'limited'
    }).length,
    unread: bots.filter((bot) => bot.unread).length,
    working: bots.filter((bot) => bot.status === 'working' || bot.status === 'monitoring').length
  }
}

/** A bot's face in the folded header: the busiest of it and its workspaces. Unread is its home's
 *  alone; new Up next suggestions aren't messages, so the row counts them on its own. */
export function botPreviewFacts(input: {
  own: WorktreeStatus
  workspaces: readonly WorktreeStatus[]
  homeUnread: boolean
  paused: boolean
}): BotPreviewFacts {
  const statuses = [input.own, ...input.workspaces]
  const issue = ISSUES.find((kind) => statuses.includes(kind))
  return {
    status: rollUpBotStatus(input.own, input.workspaces),
    attention: statuses.includes('permission'),
    ...(issue ? { issue } : {}),
    unread: input.homeUnread,
    paused: input.paused
  }
}
