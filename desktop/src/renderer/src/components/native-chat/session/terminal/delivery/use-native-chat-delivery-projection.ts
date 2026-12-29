import { useMemo } from 'react'
import type { NativeChatLaunchPrompt } from '../../../drafts/native-chat-launch-prompt'
import type { useNativeChatRetainedSession } from '../read/use-native-chat-retained-session'
import { launchPromptAsMessage } from './native-chat-pending'


export function useNativeChatDeliveryProjection(
  paneLaunchPrompt: NativeChatLaunchPrompt | null,
  session: ReturnType<typeof useNativeChatRetainedSession>
) {
  const launchPromptMessage = useMemo(
    () => launchPromptAsMessage(paneLaunchPrompt, session.messages),
    [paneLaunchPrompt, session.messages]
  )
  const sessionWithLaunchPrompt = useMemo<typeof session>(() => {
    if (!launchPromptMessage) {
      return session
    }
    return { ...session, messages: [...session.messages, launchPromptMessage] }
  }, [launchPromptMessage, session])

  // Only the retained session knows when the CLI actually replaced its transcript.
  return { launchPromptMessage, sessionWithLaunchPrompt }
}
