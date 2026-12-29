import type { Translate } from '@/i18n/use-translate'
import type { Bot } from '../../../../shared/bot-types'
import { revealTerminalPane } from '@/lib/workspace/activation/reveal-terminal-pane'
import { THIS_COMPUTER_HOST_ID } from '@/lib/files/os-open/this-computer-host'
import { webTerminalMirroredTabId } from '@/runtime/hosted-terminals/placement/web-session-terminal-placement'

export const memberStates = (t: Translate) => ({
  starting: t('roomPresence.starting', 'Starting · Check terminal'),
  idle: t('roomPresence.idle', 'Ready'),
  busy: t('roomPresence.busy', 'Working'),
  permission: t('roomPresence.permission', 'Review request'),
  blocked: t('roomPresence.blocked', 'Waiting for input'),
  stuck: t('roomPresence.stuck', 'Check terminal'),
  unavailable: t('roomPresence.unavailable', 'Cannot connect'),
  unknown: t('roomPresence.unknown', 'Checking'),
  unstarted: t('roomPresence.unstarted', 'Not started'),
  offline: t('roomPresence.offline', 'Disconnected')
})

export type Presence = {
  sessionId?: string
  botId: string
  state: keyof ReturnType<typeof memberStates>
  model?: string
  effort?: string
  target?: { tabId: string; leafId: string; worktreeId: string }
}

export function reportDetails(t: Translate, bot: Bot, row?: Presence | null): string[] {
  const fallback = t('roomPresence.default', 'Default')
  const unknown = t('roomPresence.missing', 'Unknown')
  const effort = t('roomPresence.effort', 'Effort')
  return [
    `${t('roomPresence.requested', 'Next launch')} · ${bot.launch?.model || fallback} · ${effort} ${bot.launch?.options?.effort || fallback}`,
    `${t('roomPresence.actual', 'Reported by CLI')} · ${row?.model || unknown} · ${effort} ${row?.effort || unknown}`
  ]
}

// Menu entries can outlive a thread or the terminal that was under the pointer.
export function revealMember(before: Presence, after?: Presence | null): boolean {
  const old = before.target
  const target = after?.target
  if (
    !old ||
    !target ||
    !before.sessionId ||
    before.sessionId !== after?.sessionId ||
    before.botId !== after.botId ||
    old.tabId !== target.tabId ||
    old.leafId !== target.leafId ||
    old.worktreeId !== target.worktreeId
  ) {
    return false
  }
  return revealTerminalPane({
    ...target,
    tabId: webTerminalMirroredTabId(target.tabId),
    executionHostId: THIS_COMPUTER_HOST_ID
  })
}
