// Read the original Items stream. Opening a row uses the same renderer, question id,
// confirmation and receipt as a member's Home. A board card never copies those events.
import { useState } from 'react'
import { useNow } from '@/lib/window-activity/use-now'
import { useTranslate } from '@/i18n/use-translate'
import { useBots } from '@/lib/bot-catalog'
import { botRefKey } from '@/lib/bot-hosts'
import { useBotHostOffline } from '@/lib/bot-host-views'
import type { Bot } from '../../../../shared/bot-types'
import { BOT_ITEM_NO_FILTER } from '../../../../shared/bots/bot-item-groups'
import { useBotItems } from '../bots/items/use-bot-items'
import { useBotItemsShownList } from '../bots/items/use-bot-items-shown-list'
import { useBotItemWalk } from '../bots/items/use-bot-item-walk'
import { BotItemPane } from '../bots/items/BotItemPane'
import { BotItemRowFace } from '../bots/items/BotItemRowFace'
import { BotItemStatusIcon } from '../bots/items/BotItemStatusIcon'

function Items({
  bot,
  waiting,
  selected,
  choose
}: {
  bot: Bot
  waiting: boolean
  selected: string | null
  choose: (name: string | null) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const offline = useBotHostOffline(bot.hostId)
  const read = useBotItems(bot)
  const key = botRefKey(bot)
  const list = useBotItemsShownList(bot, read.read, BOT_ITEM_NO_FILTER, useNow(60_000), '')
  const walk = useBotItemWalk(list, `board:${key}`)
  if (selected && selected !== key) {
    return null
  }
  if (walk.uid && selected === key) {
    return (
      <div data-desk-item="" className="absolute inset-0 z-10 flex min-h-0 flex-col bg-background">
        <BotItemPane
          bot={bot}
          uid={walk.uid}
          listed={list.items.find((item) => item.uid === walk.uid)}
          walk={walk}
          offline={offline}
          onBack={() => {
            walk.close()
            choose(null)
          }}
          named
        />
      </div>
    )
  }
  const shown = waiting ? list.items.filter((item) => item.status === 'needs_you') : list.items
  if (!shown.length && read.state !== 'failed' && !read.refreshFailed) {
    return null
  }
  const rows = [...shown].sort(
    (a, b) => Number(b.status === 'needs_you') - Number(a.status === 'needs_you')
  )
  return (
    <div className="flex flex-wrap items-center gap-1" data-desk-items="">
      {rows.map((item) => (
        <button
          key={item.uid}
          type="button"
          className="flex max-w-full items-center gap-2 rounded-md px-2 py-1 text-left text-sm hover:bg-muted"
          onClick={() => {
            walk.open(item.uid)
            choose(key)
          }}
        >
          <BotItemRowFace bot={bot} />
          <span className="text-xs text-muted-foreground">{bot.name}</span>
          <BotItemStatusIcon status={item.status} />
          <span className="truncate">{item.title}</span>
          {item.status === 'needs_you' && (
            <span className="shrink-0 text-xs font-medium">{t('desk.needs', 'Needs you')}</span>
          )}
        </button>
      ))}
      {!waiting && list.loadMoreClosed && (
        <button
          type="button"
          className="text-xs underline"
          onClick={() => void list.loadMoreClosed?.()}
        >
          {t('desk.more', 'Show more')}
        </button>
      )}
      {(read.state === 'failed' || read.refreshFailed) && (
        <button type="button" className="text-xs text-destructive underline" onClick={read.retry}>
          {bot.name} · {t('desk.retry', 'Could not refresh. Retry')}
        </button>
      )}
    </div>
  )
}
export function BoardItems({ waiting }: { waiting: boolean }): React.JSX.Element {
  const bots = useBots()
  const [active, choose] = useState<string | null>(null)
  const selected = bots.some((b) => botRefKey(b) === active) ? active : null
  return (
    <div
      className="max-h-[30%] shrink-0 overflow-y-auto border-b px-4 py-2 empty:hidden"
      data-desk-sources=""
    >
      {bots.map((bot) => (
        <Items
          key={botRefKey(bot)}
          bot={bot}
          waiting={waiting}
          selected={selected}
          choose={choose}
        />
      ))}
    </div>
  )
}
