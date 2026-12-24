import type { ReactNode } from 'react'
import { cn } from '@/lib/class-names'
import type { BotChatIdentity } from '../../../bots/use-bot-chat-identity'
import { BotAvatarTile } from '../../../bots/BotAvatar'

/** Lines a block under a member's speech up with its bubble: the avatar's `w-6` and its `gap-2`. */
export const NATIVE_CHAT_MEMBER_SPEECH_INDENT = 'ps-8'

/** What a member says, in its own chat and in a group: its avatar and name where a turn's speech
 *  opens, and the words in a pale bubble as wide as they need, up to the whole column. */
export function NativeChatMemberSpeech({
  speaker,
  opens,
  children
}: {
  speaker: BotChatIdentity
  /** Its turn's first words, which carry the avatar and the name for the turn. */
  opens: boolean
  children: ReactNode
}): React.JSX.Element {
  return (
    <div data-native-chat-member-speech className="flex min-w-0 items-start gap-2">
      <div aria-hidden className="w-6 shrink-0 select-none">
        {opens ? (
          <BotAvatarTile
            src={speaker.src}
            outfit={speaker.outfit}
            fallback={speaker.fallback}
            className="size-6 text-xs"
          />
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col items-start gap-1">
        {opens ? (
          <span
            data-native-chat-member-name
            data-native-chat-find-skip
            title={speaker.name}
            className="max-w-full truncate text-xs text-chat-foreground-faint"
          >
            {speaker.name}
          </span>
        ) : null}
        <div
          data-native-chat-member-bubble
          className={cn(
            // The user bubble's shape. Its tint is mixed here, so a theme's color for the person's
            // own messages never paints a member's.
            'w-fit min-w-0 max-w-full rounded-xl border border-chat-user-border px-3.5 py-2.5',
            'bg-[color-mix(in_srgb,var(--chat-source-foreground)_var(--chat-user-mix),var(--chat-canvas))]',
            // A frame has no width of its own to stretch the bubble with.
            'has-[iframe,[data-native-chat-inline-visual],.mermaid-block]:w-full'
          )}
        >
          {children}
        </div>
      </div>
    </div>
  )
}
