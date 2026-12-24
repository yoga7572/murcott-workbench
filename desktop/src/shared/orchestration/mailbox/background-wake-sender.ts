import { BOT_ITEM_MAIL_SENDER } from '../../bots/bot-item-mail-sender'

export const AUTOMATION_RUN_OWNER_NOTICE_SENDER = 'murcott:automations'
export const BOT_SIDE_CHAT_NOTICE_SENDER = 'murcott:side-chat'

/** Murcott's own sender for a chat worker's background-task wake: not the coordinator, and no new work. */
export const BACKGROUND_WAKE_SENDER = 'murcott:background-tasks'

/** A background job's exit wake: Murcott's sender, or the `murcott-bg-wake` helper's name for it. */
export function isBackgroundWakeSender(from: string | undefined): boolean {
  return from === BACKGROUND_WAKE_SENDER || from === 'murcott-bg-wake'
}

/** The name a send is stored under: both names of a background-task wake become Murcott's one sender. */
export function storedSenderName(from: string | undefined): string | undefined {
  return isBackgroundWakeSender(from) ? BACKGROUND_WAKE_SENDER : from
}

/** Whether mail from this sender gets a `[Reply: ...]` line: Murcott's own system senders take no reply. */
export function offersReplyHint(from: string | undefined): boolean {
  return (
    from !== BOT_ITEM_MAIL_SENDER &&
    from !== AUTOMATION_RUN_OWNER_NOTICE_SENDER &&
    from !== BOT_SIDE_CHAT_NOTICE_SENDER &&
    !isBackgroundWakeSender(from)
  )
}
