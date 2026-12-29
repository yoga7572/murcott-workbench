import { Check, ChevronRight, CircleAlert, CircleCheck, CircleX, X } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { stripAnsiEscapeSequences } from '../../../../shared/terminal/protocol/escape/ansi-escape-sequences'
import type { CandidateChecks, CheckCard, CheckResult } from './task-contract'
import { TaskEvent, TaskToneText, type TaskTone } from './TaskEvent'
import { shortCommit } from './task-groups'

const isPassed = (result: CheckResult): boolean => result.exit === 0 && !result.timeout

export const checkDuration = (ms: number): string =>
  ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(ms < 10_000 ? 1 : 0)} s`

/** What the host established about a candidate. Anything it did not finish is never "passed". */
export function hostCheckSummary(
  t: Translate,
  checks: CandidateChecks,
  card: CheckCard | undefined
): { text: string; tone: TaskTone } {
  const total = checks.commands.length
  switch (checks.state) {
    case 'interrupted':
      return {
        tone: 'warn',
        text: t(
          'components.murcottTasks.check.interrupted',
          'Checks were interrupted. Run them again before accepting this candidate.'
        )
      }
    case 'passed':
      return {
        tone: 'good',
        text: t('components.murcottTasks.check.passed', 'All passed ({{n}})', { n: total })
      }
    case 'failed': {
      const results = card?.results ?? []
      return {
        tone: 'bad',
        text: t('components.murcottTasks.check.failed', 'Failed {{failed}} of {{n}}', {
          failed: results.filter((result) => !isPassed(result)).length,
          n: results.length || total
        })
      }
    }
    case 'queued':
      return { tone: 'quiet', text: t('components.murcottTasks.check.queued', 'Waiting to run') }
    case 'running':
      return {
        tone: 'quiet',
        text: t('components.murcottTasks.check.running', 'Running {{i}} of {{n}}', {
          i: Math.min(total, checks.done + 1),
          n: total
        })
      }
    case 'skipped':
      return { tone: 'warn', text: t('components.murcottTasks.check.skipped', 'Did not run') }
    case 'undeclared':
      return {
        tone: 'warn',
        text: t('components.murcottTasks.check.undeclared', 'No check commands were set')
      }
    default:
      return { tone: 'warn', text: t('components.murcottTasks.check.none', 'Has not run yet') }
  }
}

export function checkoutNotice(
  t: Translate,
  observation: CheckCard['checkoutAtFinish'],
  cand: string
): string | null {
  const values = { commit: shortCommit(cand) }
  switch (observation) {
    case 'not_head':
      return t(
        'components.murcottTasks.check.moved',
        'When checks finished, the working copy was on a different commit. These results cover only {{commit}}.',
        values
      )
    case 'dirty':
      return t(
        'components.murcottTasks.check.uncommitted',
        'Checks covered {{commit}}. The working copy had additional uncommitted changes when they finished.',
        values
      )
    case 'commit_missing':
    case 'unreadable':
      return t(
        'components.murcottTasks.check.unverified',
        'Checks covered {{commit}}. The host could not confirm that the working copy still matched it.',
        values
      )
    case 'released':
      return t(
        'components.murcottTasks.check.released',
        'Checks covered {{commit}}. The working copy had been released when checks finished.',
        values
      )
    default:
      return null
  }
}

function skipReason(t: Translate, reason: string | null): string {
  switch (reason) {
    case 'dirty':
      return t(
        'components.murcottTasks.check.skipDirty',
        'The working copy had changes that are in no commit, so this commit is not all of the work.'
      )
    case 'not_head':
      return t(
        'components.murcottTasks.check.skipNotHead',
        'The delivered commit is not the one the working copy is on.'
      )
    case 'commit_missing':
      return t(
        'components.murcottTasks.check.skipCommitMissing',
        'The repository does not have this commit.'
      )
    case 'unreadable':
      return t(
        'components.murcottTasks.check.skipUnreadable',
        'The host could not read the working copy, so it can’t tell whether everything is committed.'
      )
    default:
      return t(
        'components.murcottTasks.check.skipOther',
        'The host could not prepare or start the checks.'
      )
  }
}

function resultWord(t: Translate, result: CheckResult): string {
  if (result.timeout) {
    return t('components.murcottTasks.check.timedOut', 'Timed out')
  }
  return result.signal
    ? t('components.murcottTasks.check.signal', 'Ended by {{signal}}', { signal: result.signal })
    : t('components.murcottTasks.check.exit', 'Exit code {{code}}', { code: String(result.exit) })
}

function CheckResultRow({ result }: { result: CheckResult }): React.JSX.Element {
  const t = useTranslate()
  const passed = isPassed(result)
  const output = stripAnsiEscapeSequences(result.tail)
  const cut = result.bytes > new TextEncoder().encode(result.tail).length
  return (
    <Collapsible>
      <CollapsibleTrigger variant="full-bleed-row">
        <span className="flex min-w-0 flex-1 items-center gap-2 px-3 text-xs font-normal">
          <ChevronRight className="size-3.5 shrink-0 text-muted-foreground group-data-[state=open]:rotate-90" />
          {passed ? (
            <Check className="size-3.5 shrink-0 text-status-success" />
          ) : (
            <X className="size-3.5 shrink-0 text-destructive" />
          )}
          <span className="min-w-0 flex-1 truncate font-mono">{result.command}</span>
          <TaskToneText tone={passed ? 'quiet' : 'bad'}>{resultWord(t, result)}</TaskToneText>
          <span className="shrink-0 tabular-nums text-muted-foreground">
            {checkDuration(result.ms)}
          </span>
        </span>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-col gap-1 px-3 pb-2">
          {output.trim() ? (
            <pre className="scrollbar-sleek max-h-72 overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap wrap-anywhere">
              {output}
            </pre>
          ) : (
            <p className="text-xs text-muted-foreground">
              {t('components.murcottTasks.check.noOutput', 'It printed nothing.')}
            </p>
          )}
          {cut ? (
            <p className="text-2xs text-muted-foreground">
              {t(
                'components.murcottTasks.check.cut',
                'Only the end is shown; the whole output is {{n}} bytes.',
                { n: result.bytes }
              )}
            </p>
          ) : null}
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

const LOOK = {
  passed: { icon: CircleCheck, tone: 'good' },
  failed: { icon: CircleX, tone: 'bad' },
  skipped: { icon: CircleAlert, tone: 'warn' }
} as const

export function TaskCheckCard({
  card,
  round
}: {
  card: CheckCard
  round: string
}): React.JSX.Element {
  const t = useTranslate()
  const titles = {
    passed: t('components.murcottTasks.check.titlePassed', 'Host check passed · {{round}}', {
      round
    }),
    failed: t('components.murcottTasks.check.titleFailed', 'Host check failed · {{round}}', {
      round
    }),
    skipped: t('components.murcottTasks.check.titleSkipped', 'Host check did not run · {{round}}', {
      round
    })
  }
  const notice = checkoutNotice(t, card.checkoutAtFinish, card.cand)
  return (
    <TaskEvent
      card={card}
      icon={LOOK[card.state].icon}
      tone={LOOK[card.state].tone}
      title={titles[card.state]}
      side={
        card.stale ? (
          <Badge variant="compactMuted">
            {card.stale === 'rerun'
              ? t('components.murcottTasks.check.rerun', 'Earlier run')
              : t('components.murcottTasks.check.replaced', 'Earlier round')}
          </Badge>
        ) : null
      }
    >
      {notice ? <TaskToneText tone="warn">{notice}</TaskToneText> : null}
      {card.state === 'skipped' ? (
        <p className="text-xs text-muted-foreground">{skipReason(t, card.reason)}</p>
      ) : (
        <div className="divide-y divide-border overflow-hidden rounded-md border border-border">
          {card.results.map((result, index) => (
            <CheckResultRow key={`${index}:${result.command}`} result={result} />
          ))}
        </div>
      )}
    </TaskEvent>
  )
}
