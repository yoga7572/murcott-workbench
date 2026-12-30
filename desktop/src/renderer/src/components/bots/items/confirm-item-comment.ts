import { callBotRpc, type BotRef } from '@/lib/bot-hosts'
import type { BotItemCommentSkill } from '../../../../../shared/bots/bot-items'
import { isThisComputerHost } from '@/lib/files/os-open/this-computer-host'
import { windowBridge } from '@/web/window-bridge'

/** Start the RPC only once the user has closed the native confirmation dialog. */
async function confirmItemComment(
  hostId: BotRef['hostId'],
  uid: string,
  text: string,
  requestId?: string
): Promise<string | undefined> {
  if (typeof window === 'undefined' || !isThisComputerHost(hostId)) {
    return requestId
  }
  const permit = await windowBridge()?.confirmItem?.({ uid, text })
  if (permit === false) {
    throw Object.assign(new Error('Cancelled'), { code: 'answer_cancelled' })
  }
  return permit ?? requestId
}

/** `images`: chat-attachment paths on the bot's host; files ride in `text` as `@path`. `requestId`:
 *  this comment's id, so a resend returns the comment already made; only for a host that takes it. */
export async function commentOnBotItem(
  bot: BotRef,
  uid: string,
  text: string,
  images: readonly string[] = [],
  requestId?: string,
  questionId?: string,
  plain = false,
  skills: readonly BotItemCommentSkill[] = [],
  skipped: readonly number[] = []
): Promise<unknown> {
  const deliveryId = await confirmItemComment(bot.hostId, uid, text, requestId)
  return callBotRpc(bot, 'bots.items.owner.comment', {
    botId: bot.id,
    item: uid,
    text,
    // An older host refuses these fields, so a comment without them leaves them off.
    ...(images.length > 0 ? { images } : {}),
    ...(deliveryId ? { requestId: deliveryId } : {}),
    ...(questionId ? { questionId } : {}),
    ...(plain ? { plain } : {}),
    ...(skills.length > 0 ? { skills } : {}),
    ...(skipped.length > 0 ? { skipped } : {})
  })
}
