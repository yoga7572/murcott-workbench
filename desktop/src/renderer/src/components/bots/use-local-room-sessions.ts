import { useSyncExternalStore } from 'react'
import { botHostTarget } from '@/lib/bot-hosts'
import { THIS_COMPUTER_HOST_ID } from '@/lib/files/os-open/this-computer-host'
import { subscribeStructuredAgentSessionStatus } from '@/runtime/native-chat/requests/structured-agent-session-subscriptions'
import { updateRoomSessions, type ActiveSessions } from './local-room-activity'
import { homeLines, type HomeLine } from './local-home-lines'
import { isThisComputerHost } from '@/lib/files/os-open/this-computer-host'
import type { AgentSessionStatusEvent } from '../../../../shared/agent-session/agent-session-wire'
import type { Bot } from '../../../../shared/bot-types'

// The local host publishes each seat as a terminal as well. Keep this second
// view keyed by room session, out of the global pane and workspace counts.
const listeners = new Set<() => void>()
let live: ActiveSessions | null = null
let previews: ReadonlyMap<string, HomeLine> = new Map()
let stop: (() => void) | null = null

function publish(event: AgentSessionStatusEvent) {
  const next = updateRoomSessions(live, event)
  const nextLines = homeLines(previews, event)
  if (next === live && previews === nextLines) {
    return
  }
  live = next
  previews = nextLines
  for (const notify of listeners) {
    notify()
  }
}

function connect() {
  let closed = false
  let close: (() => void) | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let generation = 0
  const run = () => {
    const mine = ++generation
    const current = () => !closed && generation === mine
    const retry = () => {
      if (!current()) {
        return
      }
      generation++
      close?.()
      close = undefined
      timer = setTimeout(run, 3000)
      publish({ type: 'end' })
    }
    void subscribeStructuredAgentSessionStatus(
      botHostTarget(THIS_COMPUTER_HOST_ID),
      (event) => {
        if (!current()) {
          return
        }
        if (event.type === 'end') {
          retry()
        } else {
          publish(event)
        }
      },
      retry,
      retry
    )
      .then((sub) => {
        if (current()) {
          close = () => sub.unsubscribe()
        } else {
          sub.unsubscribe()
        }
      })
      .catch(retry)
  }
  run()
  return () => {
    closed = true
    clearTimeout(timer)
    close?.()
    live = null
    previews = new Map()
  }
}

function subscribe(notify: () => void) {
  listeners.add(notify)
  stop ??= connect()
  return () => {
    listeners.delete(notify)
    if (listeners.size === 0) {
      stop?.()
      stop = null
    }
  }
}

const inactive = () => () => {}
const snapshot = () => live
const blank = () => null

export function useLocalRoomSessions(enabled: boolean) {
  return useSyncExternalStore(enabled ? subscribe : inactive, enabled ? snapshot : blank, blank)
}

export function useLocalHomeLine(bot: Bot, skip: boolean): HomeLine | null {
  const id = !skip && !bot.paused && isThisComputerHost(bot.hostId) ? bot.chatSessionId : null
  return useSyncExternalStore(
    id ? subscribe : inactive,
    () => (id ? (previews.get(id) ?? null) : null),
    blank
  )
}
