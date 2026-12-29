// A local slash-command marker records intent. It cannot attest to CLI execution or clear history.

import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import { setBoundedScopeCacheEntry } from '../../../../../../../shared/native-chat/input/composer/native-chat-scope-cache'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

/** Local slash-command feedback replaces user-turn echoes for commands dispatched into the TUI. */
export type NativeChatCommandMarker = {
  id: string
  command: string
  sentAt: number
  /** What the host answered, for a command the agent never saw. */
  output?: string
}

export type NativeChatCommandMarkerScope = {
  paneKey: string
  agent: string
  sessionId: string | null
}

const COMMAND_MARKER_LIMIT = 8
const commandMarkerCache = new Map<string, NativeChatCommandMarker[]>()
let commandMarkerCounter = 0

function commandMarkerScopeKey(scope: NativeChatCommandMarkerScope): string {
  return `${scope.paneKey}\0${scope.agent}\0${scope.sessionId ?? ''}`
}

export function readCommandMarkerCache(
  scope: NativeChatCommandMarkerScope
): NativeChatCommandMarker[] {
  return [...(commandMarkerCache.get(commandMarkerScopeKey(scope)) ?? [])]
}

export function appendCommandMarkerCache(
  scope: NativeChatCommandMarkerScope,
  command: string,
  sentAt = Date.now(),
  output?: string
): NativeChatCommandMarker[] {
  commandMarkerCounter += 1
  const key = commandMarkerScopeKey(scope)
  // Cache feedback across native/TUI remounts because slash commands create no transcript turn.
  const next = [
    ...(commandMarkerCache.get(key) ?? []),
    {
      id: `${sentAt}-${commandMarkerCounter}`,
      command,
      sentAt,
      ...(output === undefined ? {} : { output })
    }
  ].slice(-COMMAND_MARKER_LIMIT)
  // Bound scope keys as well as per-scope markers; changing session ids would otherwise grow the cache forever.
  setBoundedScopeCacheEntry(commandMarkerCache, key, next)
  return [...next]
}

/** Host answers can be shown verbatim. A PTY request has no command result here. */
export function commandMarkersAsMessages(
  markers: readonly NativeChatCommandMarker[],
  t: Translate = translate
): NativeChatMessage[] {
  return markers.map((marker) => ({
    id: `command:${marker.id}`,
    role: 'system' as const,
    // Why: a host answer is one sentence, so it reads as the aside it replaces, not a grid.
    blocks: [
      {
        type: 'text' as const,
        text:
          marker.output ??
          t('components.native-chat.commandMarker.request', 'Terminal command · {{command}}', {
            command: marker.command
          })
      }
    ],
    timestamp: marker.sentAt,
    source: 'scrape' as const
  }))
}
