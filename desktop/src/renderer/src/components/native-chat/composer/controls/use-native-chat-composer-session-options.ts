import { useNativeChatSessionOptions } from '../../session/options/terminal/use-native-chat-session-options'
import type { NativeChatComposerProps } from '../native-chat-composer-types'
import type { NativeChatSendHandle } from '../../session/terminal/send/native-chat-runtime-send'
import type { NativeChatPtySessionOptionsSurface } from '../../../../../../shared/native-chat/input/session-options/native-chat-pty-session-options'
import { nativeChatCommandOpensTerminal } from '../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import { useCallback, useMemo } from 'react'
import type {
  SessionOptionDescriptor,
  SessionOptionsSurface
} from '../../../../../../shared/native-chat/input/native-chat-session-options'

type ComposerSessionOptionsArgs = Pick<
  NativeChatComposerProps,
  | 'agent'
  | 'terminalTabId'
  | 'targetPtyId'
  | 'paneKey'
  | 'onSwitchToTerminal'
  | 'structuredTransport'
>

export function useNativeChatComposerSessionOptions({
  agent,
  terminalTabId,
  targetPtyId,
  onSwitchToTerminal,
  paneKey,
  structuredTransport
}: ComposerSessionOptionsArgs): {
  /** What a PTY command send needs from the session options. */
  ptyCommandRouting: {
    sessionOptionsSurface: NativeChatPtySessionOptionsSurface | null
    /** Switches to Terminal once a command that opens a TUI screen is in. */
    onCommandSent: (command: string, delivery: NativeChatSendHandle) => void
  }
  surface: SessionOptionsSurface | null
  snapshot: SessionOptionDescriptor[]
} {
  const pty = useNativeChatSessionOptions({
    agent,
    terminalTabId,
    targetPtyId,
    onAgentPicker: onSwitchToTerminal,
    paneKey
  })
  const onCommandSent = useCallback(
    (command: string, delivery: NativeChatSendHandle) => {
      if (!onSwitchToTerminal || !nativeChatCommandOpensTerminal(agent, command)) {
        return
      }
      // Why: leaving the chat cancels its pending writes, so switch only once the command is in.
      void delivery.outcome?.then((outcome) => {
        if (outcome === 'submitted') {
          onSwitchToTerminal()
        }
      })
    },
    [agent, onSwitchToTerminal]
  )
  // A terminal tab's CLI is already running by the time its chat is shown.
  const terminalSurface = useMemo(
    () => (pty.surface ? { ...pty.surface, running: pty.running } : null),
    [pty.surface, pty.running]
  )
  return {
    ptyCommandRouting: {
      sessionOptionsSurface: pty.surface,
      onCommandSent
    },
    surface: structuredTransport?.optionsSurface ?? terminalSurface,
    snapshot: structuredTransport?.optionSnapshot ?? pty.snapshot
  }
}
