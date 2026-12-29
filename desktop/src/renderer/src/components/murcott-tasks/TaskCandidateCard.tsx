import { useContext, useState } from 'react'
import { GitCommitHorizontal } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { CandidateCard, CheckCard, CounterCard, SeatOffer, TaskCard } from './task-contract'
import { OpenCandidateChanges } from './open-candidate-changes'
import { useTaskTerminal } from './open-seat-terminal'
import { CounterexampleForm, ReturnForm, ReviewForm } from './TaskCandidateForms'
import { checkDuration, checkoutNotice, hostCheckSummary } from './TaskCheckCard'
import { TaskEvent, TaskToneText } from './TaskEvent'
import { openCounters, shortCommit, waitsForVerdict } from './task-groups'
import { useSeatName } from './task-line-context'
import { TaskText } from './TaskText'
import { TaskWriteProblem } from './TaskWriteProblem'
import { useTaskWrite } from './use-task-write'
import { CounterResolution } from './CounterResolution'

/** Why this candidate can't be accepted yet, in the product's own rule: nothing unresolved, and a host check of this very candidate. */
function passHeldBack(
  t: Translate,
  card: CandidateCard,
  check: CheckCard | undefined,
  open: readonly CounterCard[]
): string | null {
  if (open.length > 0) {
    return t(
      'components.murcottTasks.candidate.heldByCounter',
      'Resolve every open counterexample with evidence or return this round.'
    )
  }
  return (card.checks.state === 'passed' || card.checks.state === 'failed') &&
    check?.cand === card.cand &&
    check.results.length > 0 &&
    check.results.length === card.checks.commands.length &&
    check.results.every((result, i) => result.command === card.checks.commands[i])
    ? null
    : t(
        'components.murcottTasks.candidate.heldByCheck',
        'It can’t pass until the host has checked this candidate.'
      )
}

function Fact({ name, children }: { name: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <div className="flex min-w-0 gap-3">
      <dt className="w-32 shrink-0 text-xs leading-5 text-muted-foreground">{name}</dt>
      <dd className="min-w-0 flex-1 text-sm">{children}</dd>
    </div>
  )
}

function FactGroup({
  title,
  children
}: {
  title: string
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <section aria-label={title} className="flex min-w-0 flex-col gap-1.5">
      <h4 className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
        {title}
      </h4>
      <dl className="flex min-w-0 flex-col gap-1">{children}</dl>
    </section>
  )
}

const changedLines = (card: CandidateCard): string => `+${card.adds ?? 0} −${card.dels ?? 0}`

function CandidateFacts({
  card,
  check,
  open
}: {
  card: CandidateCard
  check: CheckCard | undefined
  open: readonly CounterCard[]
}): React.JSX.Element {
  const t = useTranslate()
  const summary = hostCheckSummary(t, card.checks, check)
  const took = check?.results.reduce((ms, result) => ms + result.ms, 0) ?? 0
  return (
    <>
      <FactGroup title={t('components.murcottTasks.candidate.measured', 'Measured by the host')}>
        <Fact name={t('components.murcottTasks.candidate.hostCheck', 'Host check')}>
          <TaskToneText tone={summary.tone}>{summary.text}</TaskToneText>
          {took > 0 ? (
            <span className="ml-2 text-xs text-muted-foreground">{checkDuration(took)}</span>
          ) : null}
        </Fact>
        <Fact name={t('components.murcottTasks.candidate.changes', 'Changed files')}>
          {card.files === null
            ? t('components.murcottTasks.candidate.changesUnknown', 'Unknown')
            : card.files}
          {card.files === null ? null : (
            <span className="ml-2 font-mono text-xs text-muted-foreground">
              {changedLines(card)}
            </span>
          )}
        </Fact>
        <Fact name={t('components.murcottTasks.candidate.unresolved', 'Unresolved')}>
          <TaskToneText tone={open.length > 0 ? 'warn' : 'quiet'}>
            {t('components.murcottTasks.candidate.counterCount', 'Counterexamples: {{n}}', {
              n: open.length
            })}
          </TaskToneText>
        </Fact>
      </FactGroup>
      <FactGroup title={t('components.murcottTasks.candidate.claimed', 'Said by the seat')}>
        <Fact name={t('components.murcottTasks.candidate.note', 'About the change')}>
          {card.note.trim() ? (
            <TaskText text={card.note} />
          ) : (
            t('components.murcottTasks.candidate.saidNothing', 'Nothing')
          )}
          {card.dirty === true ? (
            <TaskToneText tone="warn">
              {t(
                'components.murcottTasks.candidate.dirty',
                'It also had changes that are in no commit.'
              )}
            </TaskToneText>
          ) : null}
        </Fact>
        <Fact name={t('components.murcottTasks.candidate.report', 'Its report')}>
          {card.receipt ? (
            <>
              <TaskToneText tone={card.receipt.work === 'BLOCKED' ? 'warn' : 'quiet'}>
                {card.receipt.work === 'BLOCKED'
                  ? t('components.murcottTasks.candidate.blocked', 'Blocked')
                  : t('components.murcottTasks.candidate.done', 'Done')}
              </TaskToneText>
              <TaskText text={card.receipt.text} muted />
            </>
          ) : (
            t('components.murcottTasks.candidate.noReport', 'None yet')
          )}
        </Fact>
      </FactGroup>
    </>
  )
}

type OpenForm = 'return' | 'counter' | 'review' | null

export function TaskCandidateCard({
  task,
  card,
  cards,
  offers
}: {
  task: string
  card: CandidateCard
  cards: readonly TaskCard[]
  offers: readonly SeatOffer[]
}): React.JSX.Element {
  const t = useTranslate()
  const seat = useSeatName()(card.seat)
  const [form, setForm] = useState<OpenForm>(null)
  const [reason, setReason] = useState('')
  const openChanges = useContext(OpenCandidateChanges)
  const preview = useTaskTerminal({ task, cand: card.cand })
  const pass = useTaskWrite('tasks.judge', `${card.cand} PASS`)
  const recheck = useTaskWrite('tasks.check', card.cand)
  const waiting = waitsForVerdict(card)
  const open = openCounters(cards)
  const seen = open.map((counter) => counter.id)
  const check = cards.find(
    (entry): entry is CheckCard => entry.type === 'check' && entry.id === card.checks.ref
  )
  const heldBack = passHeldBack(t, card, check, open)
  const interrupted = card.checks.state === 'interrupted'
  const notice = checkoutNotice(t, card.checks.checkoutAtFinish, card.cand)
  const allowed = (action: string): boolean => card.actions.includes(action)
  const passFirst = heldBack === null && card.checks.state === 'passed'
  const reviewers = offers.filter((offer) => offer.does === 'review' && offer.target === card.cand)
  const toggleForm = (next: Exclude<OpenForm, null>): void =>
    setForm((shown) => (shown === next ? null : next))
  const closeForm = (): void => setForm(null)
  const retry = t('components.murcottTasks.write.retry', 'Retry')
  const reasonLabel = t(
    'components.murcottTasks.candidate.passReason',
    'Reason for accepting (optional)'
  )

  const body = (
    <>
      {waiting ? <CandidateFacts card={card} check={check} open={open} /> : null}
      {!waiting && interrupted && allowed('check') ? (
        <TaskToneText tone="warn">{hostCheckSummary(t, card.checks, check).text}</TaskToneText>
      ) : null}
      {notice && allowed('PASS') ? <TaskToneText tone="warn">{notice}</TaskToneText> : null}
      {allowed('PASS') && (!heldBack || pass.unanswered || reason) ? (
        <Input
          aria-label={reasonLabel}
          placeholder={reasonLabel}
          value={reason}
          disabled={pass.busy || pass.unanswered}
          onChange={(event) => setReason(event.target.value)}
        />
      ) : null}
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        {allowed('PASS') ? (
          <Button
            size="sm"
            variant={passFirst ? 'default' : 'secondary'}
            disabled={pass.busy || (heldBack !== null && !pass.unanswered)}
            onClick={() =>
              void pass
                .run({
                  task,
                  cand: card.cand,
                  verdict: 'PASS',
                  ...(reason.trim() ? { text: reason } : {}),
                  check: card.checks.ref,
                  seen,
                  judged: card.judged
                })
                .then((outcome) => {
                  if (outcome.ok) {
                    setReason('')
                  }
                })
            }
          >
            {pass.unanswered ? retry : t('components.murcottTasks.candidate.pass', 'Pass')}
          </Button>
        ) : null}
        {allowed('FAIL') ? (
          <Button
            size="sm"
            variant={waiting && !passFirst ? 'default' : 'secondary'}
            aria-expanded={form === 'return'}
            onClick={() => toggleForm('return')}
          >
            {t('components.murcottTasks.candidate.return', 'Return')}
          </Button>
        ) : null}
        <Button
          size="sm"
          variant="outline"
          disabled={!openChanges}
          onClick={() => openChanges?.(card.cand)}
        >
          {t('components.murcottTasks.candidate.viewChanges', 'View changes')}
        </Button>
        {allowed('preview') ? (
          <Button
            size="sm"
            variant="outline"
            disabled={preview.busy}
            onClick={() => void preview.open()}
          >
            {t('components.murcottTasks.candidate.preview', 'Open shell in working copy')}
          </Button>
        ) : null}
        {allowed('counter') ? (
          <Button
            size="sm"
            variant="outline"
            aria-expanded={form === 'counter'}
            onClick={() => toggleForm('counter')}
          >
            {t('components.murcottTasks.candidate.addCounter', 'Write counterexample')}
          </Button>
        ) : null}
        {allowed('check') ? (
          <Button
            size="sm"
            variant="outline"
            disabled={recheck.busy}
            onClick={() => void recheck.run({ task, cand: card.cand })}
          >
            {recheck.unanswered
              ? retry
              : check || interrupted
                ? t('components.murcottTasks.candidate.recheck', 'Run checks again')
                : t('components.murcottTasks.candidate.check', 'Run checks')}
          </Button>
        ) : null}
        {waiting ? (
          <Button
            size="sm"
            variant="outline"
            disabled={reviewers.length === 0}
            aria-expanded={form === 'review'}
            onClick={() => toggleForm('review')}
          >
            {t('components.murcottTasks.candidate.review', 'Ask for a review')}
          </Button>
        ) : null}
      </div>
      {allowed('FAIL') && card.verdict === 'PASS' ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.murcottTasks.counter.returnFirst',
            'To raise a new issue, return this candidate with a reason first. The original decision stays on the timeline.'
          )}
        </p>
      ) : null}
      {allowed('PASS') && heldBack && (!interrupted || open.length > 0) ? (
        <p className="text-xs text-muted-foreground">{heldBack}</p>
      ) : null}
      {allowed('counter') && card.receipt
        ? open.map((counter) => (
            <CounterResolution key={counter.id} task={task} candidate={card} counter={counter} />
          ))
        : null}
      {waiting && reviewers.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          {t(
            'components.murcottTasks.candidate.noReviewer',
            'No reviewer is free: it must be a seat from another vendor that is not reviewing this round already.'
          )}
        </p>
      ) : null}
      <TaskWriteProblem write={pass} />
      {preview.problem ? (
        <p role="status" className="text-xs text-muted-foreground">
          {preview.problem}
        </p>
      ) : null}
      <TaskWriteProblem write={recheck} />
      {form === 'return' && allowed('FAIL') ? (
        <ReturnForm task={task} card={card} seen={seen} judged={card.judged} onDone={closeForm} />
      ) : null}
      {form === 'counter' && allowed('counter') ? (
        <CounterexampleForm task={task} card={card} onDone={closeForm} />
      ) : null}
      {form === 'review' ? (
        <ReviewForm task={task} card={card} offers={reviewers} onDone={closeForm} />
      ) : null}
    </>
  )
  const commit = <span className="font-mono text-xs">{shortCommit(card.cand)}</span>
  if (!waiting) {
    return (
      <TaskEvent
        card={card}
        icon={GitCommitHorizontal}
        title={t('components.murcottTasks.candidate.delivered', '{{seat}} delivered round {{n}}', {
          seat,
          n: card.gen
        })}
        side={
          <>
            {commit}
            {card.files === null ? null : (
              <span className="font-mono text-xs text-muted-foreground">{changedLines(card)}</span>
            )}
            {card.verdict ? (
              <Badge variant={card.verdict === 'PASS' ? 'success' : 'warning'}>
                {card.verdict === 'PASS'
                  ? t('components.murcottTasks.verdict.passed', 'Passed')
                  : t('components.murcottTasks.verdict.returned', 'Returned')}
              </Badge>
            ) : null}
          </>
        }
      >
        {body}
      </TaskEvent>
    )
  }
  return (
    <Card size="sm" data-waiting-candidate="">
      <div className="px-4">
        <TaskEvent
          card={card}
          icon={GitCommitHorizontal}
          tone="warn"
          title={
            card.receipt?.work === 'BLOCKED'
              ? t(
                  'components.murcottTasks.candidate.roundBlocked',
                  'Round {{n}} is blocked and waits for you',
                  { n: card.gen }
                )
              : t(
                  'components.murcottTasks.candidate.roundReady',
                  'Round {{n}} is ready for your verdict',
                  { n: card.gen }
                )
          }
          side={commit}
        >
          {body}
        </TaskEvent>
      </div>
    </Card>
  )
}
