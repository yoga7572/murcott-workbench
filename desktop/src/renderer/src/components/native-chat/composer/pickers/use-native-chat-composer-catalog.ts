import { useMemo } from 'react'
import type { AgentType } from '../../../../../../shared/agent-status/contracts/agent-status-types'
import { getVerifiedNativeChatCommands } from '../../../../../../shared/native-chat/input/commands/native-chat-agent-profiles'
import {
  sessionSlashCommandSuggestions,
  type NativeChatSessionSkill,
  type SlashCommandSuggestion
} from '../../../../../../shared/native-chat/input/commands/native-chat-slash-commands'
import { nativeChatSessionSkills } from '../../../../../../shared/native-chat/input/commands/native-chat-skill-visibility'
import { structuredSessionSlashCommands } from '../../../../../../shared/agent-session/view/structured-agent-session-slash-menu'
import { withNativeChatResumeCommand } from '@/components/native-chat/composer/pickers/use-native-chat-resume-command'
import { withNativeChatSideChatRows } from '@/components/native-chat/composer/pickers/use-native-chat-side-chat-command'
import type { NativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/native-chat-structured-composer-transport'

export type NativeChatComposerCatalog = {
  agentCommands: readonly SlashCommandSuggestion[]
  sessionSkills: readonly NativeChatSessionSkill[] | undefined
}

/** Structured chats use host and session-loaded commands/skills plus Murcott /resume, /btw and /mcp; PTY chats retain curated catalogs. */
export function useNativeChatComposerCatalog(
  agent: AgentType,
  structuredTransport: NativeChatStructuredComposerTransport | undefined,
  menuAgent: AgentType,
  reported: NativeChatStructuredComposerTransport['sessionCommands']
): NativeChatComposerCatalog {
  const structured = Boolean(structuredTransport)
  const conversationCommands = structuredTransport?.conversationCommands
  const compactInstructions = structuredTransport?.compactInstructions
  const interactionModeSupported =
    structuredTransport?.optionSnapshot.some((entry) => entry.id === 'interactionMode') === true
  const typesAtRest = structuredTransport?.typesAtRest === true
  const started = structuredTransport?.optionsSurface.running !== undefined
  const accountUsage = structuredTransport?.accountUsage !== undefined
  const mcpPanel = structuredTransport?.mcpPanel !== undefined
  const fork = structuredTransport?.fork !== undefined
  const sideChat = structuredTransport?.sideChat !== undefined
  const sideChatNotReady = structuredTransport?.sideChat?.notReadyReason ?? null
  const agentCommands = useMemo(() => {
    if (!structured) {
      return getVerifiedNativeChatCommands(agent)
    }
    // Only what this chat can send; the terminal tab has the rest.
    if (typesAtRest) {
      return sessionSlashCommandSuggestions(menuAgent, reported ?? [])
    }
    const commands = withNativeChatResumeCommand(
      structuredSessionSlashCommands(agent, conversationCommands, reported, {
        compactInstructions,
        interactionModeSupported,
        mcpPanel,
        menuAgent
      }).filter(({ name }) => !started || (name !== 'model' && name !== 'effort')),
      accountUsage,
      fork
    )
    return sideChat ? withNativeChatSideChatRows(commands, sideChatNotReady) : commands
  }, [
    accountUsage,
    agent,
    menuAgent,
    fork,
    sideChat,
    sideChatNotReady,
    compactInstructions,
    conversationCommands,
    reported,
    structured,
    interactionModeSupported,
    mcpPanel,
    started,
    typesAtRest
  ])
  const sessionSkills = useMemo(
    () => (typesAtRest ? [] : nativeChatSessionSkills(menuAgent, reported)),
    [menuAgent, reported, typesAtRest]
  )
  return { agentCommands, sessionSkills }
}
