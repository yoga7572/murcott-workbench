import type { LucideIcon } from 'lucide-react'
import { useIntlLocale } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { useNow } from '@/lib/window-activity/use-now'

/** The clock time today, the date too for an earlier day. */
export function TaskTime({ at }: { at: string | null }): React.JSX.Element | null {
  const locale = useIntlLocale()
  const now = useNow(60_000)
  const date = at ? new Date(at) : null
  if (!at || !date || Number.isNaN(date.getTime())) {
    return null
  }
  const today = date.toDateString() === new Date(now).toDateString()
  return (
    <time dateTime={at} className="shrink-0 text-2xs tabular-nums text-muted-foreground">
      {new Intl.DateTimeFormat(locale, {
        ...(today ? {} : { month: 'short', day: 'numeric' }),
        hour: '2-digit',
        minute: '2-digit'
      }).format(date)}
    </time>
  )
}

const TONES = {
  quiet: 'text-muted-foreground',
  good: 'text-status-success',
  warn: 'text-status-warning-text',
  bad: 'text-destructive'
}
export type TaskTone = keyof typeof TONES

export function TaskToneText({
  tone,
  children
}: {
  tone: TaskTone
  children: React.ReactNode
}): React.JSX.Element {
  return <span className={cn('text-xs', TONES[tone])}>{children}</span>
}

/** One thing that happened to the task: a headline, then whatever belongs to it. */
export function TaskEvent({
  card,
  icon: Icon,
  tone = 'quiet',
  title,
  side,
  children
}: {
  card: { id: string; type: string; at: string | null }
  icon: LucideIcon
  tone?: TaskTone
  title: React.ReactNode
  side?: React.ReactNode
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <article data-task-card={card.type} className="flex min-w-0 gap-2.5">
      <Icon aria-hidden="true" className={cn('mt-0.5 size-4 shrink-0', TONES[tone])} />
      <div className="flex min-w-0 flex-1 flex-col gap-1.5">
        <header className="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-0.5">
          <h3 className="min-w-0 text-sm font-medium wrap-anywhere">{title}</h3>
          {side}
          <span className="ml-auto">
            <TaskTime at={card.at} />
          </span>
        </header>
        {children}
      </div>
    </article>
  )
}
