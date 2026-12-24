// Which rows hold a member's own words, and which of them opens its turn's speech with the avatar
// and the name. Work rows, cards and notices are never speech.
import { isNativeChatMurcottCard } from '../../../../../../shared/native-chat/native-chat-murcott-card'
import type { Translate } from '../../../../i18n/use-translate'
import { nativeChatAgentRowWords } from '../../messages/rows/native-chat-message-row-words'
import type { NativeChatRowTypography } from '../../viewport/virtualization/native-chat-row-height-estimate'
import type {
  NativeChatMessageSlot,
  NativeChatTranscriptSlot
} from './native-chat-transcript-slots'

/** The bubble's `py-2.5` and border. */
const BUBBLE_CHROME_PX = 22
/** The name's `text-xs` line and the `gap-1` under it. */
const NAME_PX = 20

function slotSpeaks(slot: NativeChatMessageSlot, t: Translate | undefined): boolean {
  return (
    slot.drawsMessage &&
    slot.receipt === undefined &&
    slot.updates === undefined &&
    slot.itemNotes === undefined &&
    slot.needsYou === undefined &&
    slot.message.role === 'assistant' &&
    !isNativeChatMurcottCard(slot.message) &&
    !slot.message.blocks.some((block) => block.type === 'text' && block.providerFrame) &&
    nativeChatAgentRowWords(slot.message, t).length > 0
  )
}

/** What a speech row draws around its words, which its estimate holds on top of them. */
export function nativeChatMemberSpeechChrome(
  slot: Pick<NativeChatMessageSlot, 'memberSpeech'>,
  typography: NativeChatRowTypography | undefined
): number {
  if (slot.memberSpeech === undefined) {
    return 0
  }
  return (
    (BUBBLE_CHROME_PX + (slot.memberSpeech === 'opens' ? NAME_PX : 0)) *
    (typography?.spacingScale ?? 1)
  )
}

/** Marks each row a member speaks in (`memberSpeech`), once per turn as the one that opens it, and
 *  each turn bar whose member is named by its speech instead (`speechNamesMember`). */
export function markNativeChatMemberSpeech(
  slots: readonly NativeChatTranscriptSlot[],
  memberSpeaks: boolean,
  typography: NativeChatRowTypography | undefined,
  t?: Translate
): void {
  if (!memberSpeaks) {
    return
  }
  const opened = new Set<string>()
  // Rows outside any turn: the member is named again after each prompt or turn between them.
  let openedOutsideTurns = false
  for (const slot of slots) {
    if (slot.kind !== 'message') {
      continue
    }
    const { turnKey } = slot
    if (turnKey !== undefined || slot.message.role === 'user') {
      openedOutsideTurns = false
    }
    if (!slotSpeaks(slot, t)) {
      continue
    }
    const continues = turnKey === undefined ? openedOutsideTurns : opened.has(turnKey)
    slot.memberSpeech = continues ? 'continues' : 'opens'
    slot.estimatedHeight += nativeChatMemberSpeechChrome(slot, typography)
    if (turnKey === undefined) {
      openedOutsideTurns = true
    } else {
      opened.add(turnKey)
    }
  }
  for (const slot of slots) {
    if (slot.kind === 'message' && slot.status && slot.turnKey && opened.has(slot.turnKey)) {
      slot.speechNamesMember = true
    }
  }
}
