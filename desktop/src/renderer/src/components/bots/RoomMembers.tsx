import { useEffect, useRef, useState } from 'react'
import { SquareTerminal } from 'lucide-react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { cn } from '@/lib/class-names'
import { isThisComputerHost, THIS_COMPUTER_HOST_ID } from '@/lib/files/os-open/this-computer-host'
import type { BotGroup } from '../../../../shared/bots/bot-group'
import { BotAvatar } from './BotAvatar'
import { RoomProject } from './RoomProject'
import { useBotGroupMembers } from './use-bot-group-members'

import { memberStates, reportDetails, revealMember, type Presence } from './local-member-presence'
type Props = { group: BotGroup; threadId?: string; used?: boolean }
const read = (groupId: string, threadId?: string) =>
  callBotRpc<{ members: Presence[] }>({ hostId: THIS_COMPUTER_HOST_ID }, 'bots.groups.presence', {
    groupId,
    threadId
  })

/** The host resolves membership for this conversation. The group and its threads have
 * separate CLI sessions, even when their member names and avatars are identical. */
export function RoomMembers({ group, threadId, used }: Props) {
  const t = useTranslate()
  const bots = useBotGroupMembers(group)
  const [rows, setRows] = useState<Presence[] | null>()
  const alive = useRef(false)
  const navigating = useRef(false)
  const groupId = group.id
  useEffect(() => {
    if (!isThisComputerHost(group.hostId)) {
      return
    }
    let stopped = false
    alive.current = true
    let timer: ReturnType<typeof setTimeout>
    const refresh = async () => {
      const next = await read(groupId, threadId).catch(() => null)
      if (stopped) {
        return
      }
      setRows(next?.members ?? null)
      timer = setTimeout(() => {
        void refresh()
      }, 4000)
    }
    void refresh()
    return () => {
      stopped = true
      alive.current = false
      clearTimeout(timer)
    }
  }, [groupId, threadId, group.hostId])
  if (!isThisComputerHost(group.hostId) || !bots.length) {
    return null
  }
  const words = memberStates(t)

  async function open(row: Presence) {
    if (navigating.current || !row.target) {
      return
    }
    navigating.current = true
    try {
      const next = await read(groupId, threadId).catch(() => null)
      if (!alive.current) {
        return
      }
      setRows(next?.members ?? null)
      const current = next?.members.find(
        (m) => m.sessionId === row.sessionId && m.botId === row.botId
      )
      if (revealMember(row, current)) {
        return
      }
      toast.error(
        t('roomPresence.changed', 'The terminal changed. Check the member and try again.')
      )
    } finally {
      navigating.current = false
    }
  }

  return (
    <>
      <div
        role="group"
        aria-label={t('roomPresence.title', 'Member terminals')}
        data-room-members=""
        className="flex min-w-0 shrink-0 items-center gap-1.5 overflow-x-auto border-b border-border/60 px-3 py-2"
      >
        {group.members.map((m) => {
          const bot = bots.find((b) => b.id === m.botId && b.hostId === group.hostId)
          if (!bot) {
            return null
          }
          const row = rows?.find((r) => r.sessionId === m.sessionId && r.botId === m.botId)
          const state = row?.state ?? (rows === null ? 'unavailable' : 'unknown')
          const wait = state === 'permission' || state === 'blocked' || state === 'stuck'
          const reports = reportDetails(t, bot, row)
          const details = [`${bot.name} · ${bot.agent}`, ...reports]
          if (row?.target) {
            details.push(t('roomPresence.open', 'Show terminal'))
          }
          return (
            <button
              key={m.sessionId}
              type="button"
              data-member-state={state}
              disabled={!row?.target}
              onClick={() => {
                if (row) {
                  void open(row)
                }
              }}
              title={details.join('\n')}
              aria-description={reports.join('. ')}
              aria-label={[
                bot.name,
                words[state],
                row?.target && t('roomPresence.open', 'Show terminal')
              ]
                .filter(Boolean)
                .join(' · ')}
              className={cn(
                'flex shrink-0 items-center gap-2 rounded-lg border border-border/70 px-2 py-1 text-left text-xs enabled:hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring',
                wait && 'border-amber-500/50 bg-amber-500/10'
              )}
            >
              <BotAvatar bot={bot} className="size-6 shrink-0 rounded-full" />
              <span className="min-w-0">
                <span className="block max-w-36 truncate font-medium">{bot.name}</span>
                <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                  <span
                    className={cn(
                      'size-1.5 rounded-full',
                      wait
                        ? 'bg-amber-500'
                        : state === 'busy'
                          ? 'bg-sky-500'
                          : state === 'idle'
                            ? 'bg-emerald-500'
                            : 'bg-current/50'
                    )}
                  />
                  {words[state]}
                </span>
                {row?.model ? (
                  <span
                    data-cli-report=""
                    className="block max-w-40 truncate text-[11px] text-muted-foreground"
                  >
                    {[row.model, row.effort].filter(Boolean).join(' · ')}
                  </span>
                ) : null}
              </span>
              {row?.target ? (
                <SquareTerminal
                  aria-hidden="true"
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
              ) : null}
            </button>
          )
        })}
      </div>
      <RoomProject
        key={[groupId, group.revision, used].join(':')}
        groupId={groupId}
        revision={group.revision}
      />
    </>
  )
}
