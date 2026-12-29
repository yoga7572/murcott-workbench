import { createContext, Fragment, useEffect, useState } from 'react'
import { Button } from '@/components/ui/button'
import { readCandidateDiff } from '@/lib/task-catalog'
import { useTranslate } from '@/i18n/use-translate'
import type { CandidateCard, CandidateDiff } from './task-contract'
import { CounterexampleForm } from './TaskCandidateForms'
import { shortCommit } from './task-groups'
import { useTaskLineContext } from './task-line-context'
import { describeTaskReadFailure } from './task-refusal-copy'

export const OpenCandidateChanges = createContext<((cand: string) => void) | null>(null)

type Location = { path: string; line: number; removed: boolean }

/** Only ever request the immutable pair the host recorded. Reading the checkout here would
 * also show work already started on the next round. */
export function CandidateChanges({
  task,
  card
}: {
  task: string
  card: CandidateCard
}): React.JSX.Element {
  const t = useTranslate()
  const {
    project: { environmentId, projectId }
  } = useTaskLineContext()
  const [answer, setAnswer] = useState<{ diff?: CandidateDiff; error?: unknown }>({})
  const [location, setLocation] = useState<Location | null>(null)
  const [request, setRequest] = useState(0)
  const canObject = card.actions.includes('counter')
  const cand = card.cand
  useEffect(() => {
    let current = true
    readCandidateDiff({ environmentId, projectId }, task, cand).then(
      (diff) => current && setAnswer({ diff }),
      (error: unknown) => current && setAnswer({ error })
    )
    return () => {
      current = false
    }
  }, [environmentId, projectId, task, cand, request])

  if (answer.error) {
    return (
      <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
        {describeTaskReadFailure(t, answer.error)}
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            setAnswer({})
            setRequest(request + 1)
          }}
        >
          {t('components.murcottTasks.write.retry', 'Retry')}
        </Button>
      </div>
    )
  }
  if (!answer.diff) {
    return (
      <p role="status" className="text-xs text-muted-foreground">
        {t('components.murcottTasks.changes.loading', 'Reading the changes…')}
      </p>
    )
  }
  const { files, base, truncated } = answer.diff
  const status: Record<string, string> = {
    A: t('components.murcottTasks.changes.added', 'Added'),
    M: t('components.murcottTasks.changes.modified', 'Modified'),
    D: t('components.murcottTasks.changes.deleted', 'Deleted'),
    R: t('components.murcottTasks.changes.renamed', 'Renamed')
  }
  return (
    <div className="flex min-w-0 flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 text-xs text-muted-foreground">
        <span className="font-mono">
          {shortCommit(base)} → {shortCommit(cand)}
        </span>
        {files.length === 0
          ? t('components.murcottTasks.changes.none', 'No files changed.')
          : canObject
            ? t(
                'components.murcottTasks.changes.select',
                'Select a line number to write a counterexample.'
              )
            : null}
      </div>
      {truncated ? (
        <p role="status" className="text-xs text-status-warning-text">
          {t(
            'components.murcottTasks.changes.partial',
            'This comparison is large. Some files or lines are shortened or omitted.'
          )}
        </p>
      ) : null}
      {files.map((file) => (
        <details key={file.path} open className="min-w-0 rounded-md border border-border">
          <summary className="cursor-pointer px-3 py-2 text-xs">
            <span className="font-mono wrap-anywhere">{file.path}</span>
            <span className="ml-3 text-muted-foreground">{status[file.status] ?? file.status}</span>
            <span className="ml-3 font-mono tabular-nums">
              {file.binary
                ? t('components.murcottTasks.changes.binary', 'Binary')
                : `+${file.adds} −${file.dels}`}
            </span>
          </summary>
          {file.hunks.map((hunk) => (
            <div key={hunk.header}>
              <div className="bg-muted px-3 py-1.5 font-mono text-xs wrap-anywhere text-muted-foreground">
                {hunk.header}
              </div>
              {hunk.lines.map(({ k, o, n, t: code }) => {
                const line = n ?? o
                const selected =
                  location?.path === file.path &&
                  location.line === line &&
                  location.removed === (n === null)
                const numbers = (
                  <>
                    <span className="w-1/2 text-right">{o}</span>
                    <span className="w-1/2 text-right">{n}</span>
                  </>
                )
                const numberClass =
                  'flex h-auto w-28 shrink-0 items-start gap-2 px-2 py-0 font-mono text-xs leading-5 text-muted-foreground'
                return (
                  <Fragment key={`${o}-${n}`}>
                    <div
                      className={`flex items-start font-mono text-xs leading-5 ${k === '+' ? 'bg-status-success-background text-status-success' : k === '-' ? 'bg-destructive/10 text-destructive' : ''}`}
                    >
                      {canObject && line !== null ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          className={numberClass}
                          disabled={!!location && !selected}
                          aria-pressed={selected}
                          aria-label={t(
                            'components.murcottTasks.changes.at',
                            'Write a counterexample at {{path}}, line {{line}}',
                            { path: file.path, line }
                          )}
                          onClick={() =>
                            setLocation({ path: file.path, line, removed: n === null })
                          }
                        >
                          {numbers}
                        </Button>
                      ) : (
                        <span className={numberClass}>{numbers}</span>
                      )}
                      <span className="mr-2 w-3 shrink-0">{k}</span>
                      <code className="min-w-0 flex-1 pr-2 whitespace-pre-wrap wrap-anywhere">
                        {code}
                      </code>
                    </div>
                    {selected && canObject && location ? (
                      <div className="max-w-3xl px-3 py-2">
                        <CounterexampleForm
                          task={task}
                          card={card}
                          initial={location}
                          onDone={() => setLocation(null)}
                        />
                      </div>
                    ) : null}
                  </Fragment>
                )
              })}
            </div>
          ))}
        </details>
      ))}
    </div>
  )
}
