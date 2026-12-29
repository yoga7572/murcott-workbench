import {
  CircleHelp,
  ClipboardCheck,
  FileText,
  Gavel,
  MessageSquare,
  TriangleAlert
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { MessageCard, TaskCard, TaskDetail } from './task-contract'
import { TaskCandidateCard } from './TaskCandidateCard'
import { TaskCheckCard } from './TaskCheckCard'
import { TaskDispatchCard } from './TaskDispatchCard'
import { TaskEvent, TaskToneText } from './TaskEvent'
import { findCandidate, shortCommit } from './task-groups'
import { useSeatName } from './task-line-context'
import { TaskText } from './TaskText'

function deliveryText(t: Translate, card: MessageCard, seat: string): string | null {
  switch (card.delivery) {
    case 'queued':
      return t('components.murcottTasks.message.queued', 'Waits until {{seat}} is idle', { seat })
    case 'sent':
      return t('components.murcottTasks.message.sent', 'Sent to {{seat}}', { seat })
    case 'unknown':
      return t(
        'components.murcottTasks.message.unknown',
        'It is not known whether {{seat}} got this. Check its terminal.',
        { seat }
      )
    case 'none':
      return t('components.murcottTasks.message.none', 'Did not reach {{seat}}', { seat })
    default:
      return null
  }
}

function MessageEvent({ card }: { card: MessageCard }): React.JSX.Element {
  const t = useTranslate()
  const seatName = useSeatName()
  const byYou = card.by === 'owner'
  const delivery = card.to ? deliveryText(t, card, seatName(card.to)) : null
  return (
    <TaskEvent
      card={card}
      icon={MessageSquare}
      title={byYou ? t('components.murcottTasks.message.you', 'You') : seatName(card.by)}
      side={
        <>
          <Badge variant="compactMuted">
            {card.mode === 'aside'
              ? t('components.murcottTasks.composer.note', 'Side note')
              : t('components.murcottTasks.composer.main', 'Add')}
          </Badge>
          {delivery ? (
            <TaskToneText
              tone={card.delivery === 'unknown' || card.delivery === 'none' ? 'warn' : 'quiet'}
            >
              {delivery}
            </TaskToneText>
          ) : null}
        </>
      }
    >
      <TaskText text={card.text} />
    </TaskEvent>
  )
}

function TimelineCard({
  card,
  detail
}: {
  card: TaskCard
  detail: TaskDetail
}): React.JSX.Element | null {
  const t = useTranslate()
  const seatName = useSeatName()
  const roundOf = (cand: string): string => {
    const gen = findCandidate(detail.cards, cand)?.gen
    return gen === undefined
      ? shortCommit(cand)
      : t('components.murcottTasks.round', 'Round {{n}} ({{commit}})', {
          n: gen,
          commit: shortCommit(cand)
        })
  }
  switch (card.type) {
    case 'message':
      return <MessageEvent card={card} />
    case 'rule':
      return (
        <TaskEvent
          card={card}
          icon={ClipboardCheck}
          side={<RulingBadge current={card.current} />}
          title={
            card.rev > 1
              ? t('components.murcottTasks.rule.changed', 'Acceptance criteria, version {{n}}', {
                  n: card.rev
                })
              : t('components.murcottTasks.rule.title', 'Acceptance criteria')
          }
        >
          <TaskText text={card.text} />
          {card.limits ? (
            <div>
              <p className="text-xs text-muted-foreground">
                {t('components.murcottTasks.rule.limits', 'Keep unchanged throughout this task')}
              </p>
              <TaskText text={card.limits} />
            </div>
          ) : null}
        </TaskEvent>
      )
    case 'dispatch':
      return (
        <TaskDispatchCard
          task={detail.task.id}
          card={card}
          targetRound={findCandidate(detail.cards, card.target)?.gen ?? null}
        />
      )
    case 'candidate':
      return (
        <TaskCandidateCard
          task={detail.task.id}
          card={card}
          cards={detail.cards}
          offers={detail.composer.at}
        />
      )
    case 'check':
      return <TaskCheckCard card={card} round={roundOf(card.cand)} />
    case 'receipt':
      return (
        <TaskEvent
          card={card}
          icon={FileText}
          tone={card.work === 'BLOCKED' ? 'warn' : 'quiet'}
          title={
            card.work === 'BLOCKED'
              ? t('components.murcottTasks.receipt.blocked', '{{seat}} reported it is blocked', {
                  seat: seatName(card.seat)
                })
              : t('components.murcottTasks.receipt.done', '{{seat}} reported', {
                  seat: seatName(card.seat)
                })
          }
        >
          <TaskText text={card.text} />
        </TaskEvent>
      )
    case 'counter':
      return (
        <TaskEvent
          card={card}
          icon={TriangleAlert}
          tone={card.open ? 'warn' : 'quiet'}
          title={t('components.murcottTasks.counter.title', 'Counterexample · {{round}}', {
            round: roundOf(card.cand)
          })}
          side={
            <Badge variant={card.open ? 'warning' : 'compactMuted'}>
              {card.open
                ? t('components.murcottTasks.counter.open', 'Unresolved')
                : t('components.murcottTasks.counter.closed', 'Closed')}
            </Badge>
          }
        >
          {card.path ? (
            <p className="font-mono text-xs wrap-anywhere text-muted-foreground">
              {card.line ? `${card.path}:${card.line}` : card.path}
            </p>
          ) : null}
          <TaskText text={card.text} />
          {card.resolution ? (
            <div className="border-l-2 border-status-success-border pl-3">
              <p className="text-xs text-status-success">
                {t('components.murcottTasks.counter.resolvedOn', 'Resolved on {{commit}}', {
                  commit: shortCommit(card.resolution.cand)
                })}
              </p>
              <TaskText text={card.resolution.text} />
            </div>
          ) : null}
        </TaskEvent>
      )
    case 'question':
      return (
        <TaskEvent
          card={card}
          icon={CircleHelp}
          tone={card.open ? 'warn' : 'quiet'}
          title={
            card.open
              ? t('components.murcottTasks.question.open', '{{seat}} asks you', {
                  seat: seatName(card.by)
                })
              : t('components.murcottTasks.question.answered', '{{seat}} asked', {
                  seat: seatName(card.by)
                })
          }
        >
          <TaskText text={card.text} />
        </TaskEvent>
      )
    case 'judge':
      return (
        <TaskEvent
          card={card}
          icon={Gavel}
          side={<RulingBadge current={card.current} />}
          tone={!card.current ? 'quiet' : card.verdict === 'PASS' ? 'good' : 'warn'}
          title={
            card.verdict === 'PASS'
              ? t('components.murcottTasks.judge.passed', 'You passed {{round}}', {
                  round: roundOf(card.cand)
                })
              : t('components.murcottTasks.judge.returned', 'You returned {{round}}', {
                  round: roundOf(card.cand)
                })
          }
        >
          <p className="text-xs text-muted-foreground">
            {card.replaces
              ? t(
                  'components.murcottTasks.judge.replaces',
                  'Decision v{{version}} replaces v{{before}}',
                  { version: card.version, before: card.version - 1 }
                )
              : t('components.murcottTasks.judge.version', 'Decision v{{version}}', {
                  version: card.version
                })}
            {card.check ? (
              <span title={card.check}>
                {' '}
                ·{' '}
                {t('components.murcottTasks.judge.check', 'Check {{id}}', {
                  id: card.check.slice(0, 8)
                })}
              </span>
            ) : null}
          </p>
          {card.text === card.verdict ? null : <TaskText text={card.text} muted={!card.current} />}
          {card.locations?.map((location) => (
            <p key={location.ref} className="font-mono text-xs wrap-anywhere text-muted-foreground">
              {shortCommit(location.cand)} · {location.path}
              {location.line ? `:${location.line}` : ''}
            </p>
          ))}
        </TaskEvent>
      )
    default:
      // A kind from a newer host. The rest of the task still reads.
      return null
  }
}

function RulingBadge({ current }: { current: boolean }): React.JSX.Element {
  const t = useTranslate()
  return (
    <Badge variant={current ? 'secondary' : 'compactMuted'}>
      {current
        ? t('components.murcottTasks.judge.current', 'Current')
        : t('components.murcottTasks.judge.previous', 'Superseded')}
    </Badge>
  )
}

// Search in place. Hidden cards stay mounted, preserving drafts and open forms.
function matchesDecision(card: TaskCard, query: string, t: Translate): boolean {
  if (!query) {
    return true
  }
  if (card.type === 'counter' && card.resolution) {
    return [
      card.id,
      card.text,
      card.cand,
      card.resolution.cand,
      card.resolution.text,
      card.resolution.id,
      card.path && (card.line ? `${card.path}:${card.line}` : card.path)
    ]
      .join('\n')
      .toLowerCase()
      .includes(query)
  }
  if (card.type !== 'rule' && card.type !== 'judge') {
    return false
  }
  const facts = [
    card.id,
    card.text,
    card.replaces,
    card.current
      ? t('components.murcottTasks.judge.current', 'Current')
      : t('components.murcottTasks.judge.previous', 'Superseded')
  ]
  if (card.type === 'rule') {
    facts.push(card.limits ?? null, t('components.murcottTasks.rule.title', 'Acceptance criteria'))
  } else {
    facts.push(
      card.cand,
      card.check,
      card.verdict,
      `v${card.version}`,
      card.verdict === 'PASS'
        ? t('components.murcottTasks.candidate.pass', 'Pass')
        : t('components.murcottTasks.candidate.return', 'Return')
    )
    for (const location of card.locations ?? []) {
      facts.push(location.path, location.cand, `${location.path}:${location.line ?? ''}`)
    }
  }
  return facts.join('\n').toLowerCase().includes(query)
}

export function TaskTimeline({
  detail,
  query = ''
}: {
  detail: TaskDetail
  query?: string
}): React.JSX.Element {
  const t = useTranslate()
  const term = query.trim().toLowerCase()
  const shown = detail.cards.filter((card) => matchesDecision(card, term, t))
  const matches = new Set(shown)
  return (
    <ol
      aria-label={t('components.murcottTasks.timeline', 'What happened')}
      className="flex min-w-0 flex-col gap-5"
    >
      {term ? (
        <li role="status" className="text-xs text-muted-foreground">
          {t('components.murcottTasks.judge.results', '{{n}} matching decisions', {
            n: shown.length
          })}
        </li>
      ) : null}
      {detail.cards.map((card) => (
        <li key={`${card.type}:${card.id}`} hidden={!matches.has(card)} className="min-w-0">
          <TimelineCard card={card} detail={detail} />
        </li>
      ))}
    </ol>
  )
}
