// This window's Murcott account, signed in or out, for tests and screenshots of what waits on sign-in.
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { MurcottProfileAuthStatus } from '../../../../shared/murcott-profiles/murcott-profiles'
import type { NativeChatBotKickoffView } from '../native-chat/native-chat-bot-kickoff-view'

export const MURCOTT_CONNECTED: MurcottProfileAuthStatus = {
  activeProfileId: 'p1',
  configured: true,
  state: 'connected',
  persistence: 'encrypted'
}
export const MURCOTT_SIGNED_OUT: MurcottProfileAuthStatus = { ...MURCOTT_CONNECTED, state: 'local' }

/** Sign in as the browser would finish it: `before` runs, then the window is signed in. */
export function murcottSignIn(before?: () => unknown): AppState['connectCurrentMurcottProfile'] {
  return async () => {
    await before?.()
    useAppStore.setState({ murcottProfileAuthStatus: MURCOTT_CONNECTED })
    return { status: 'connected', auth: MURCOTT_CONNECTED, activeProfileId: 'p1', profiles: [] }
  }
}

/** A bot chat that takes every send. */
export function chatTakingSends(
  send: (text: string) => Promise<boolean>
): NativeChatBotKickoffView {
  return {
    live: false,
    send,
    sendBlockedReason: () => undefined,
    bot: null,
    sessionId: 'chat-1',
    firstScreen: null,
    firstKickoffId: null
  }
}
