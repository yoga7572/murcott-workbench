import type { JSX } from 'react'
import { DialogWarning } from '@/components/ui/dialog-parts'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type { Worktree } from '../../../../../../shared/worktree/types'
import type { WorktreeAtRiskLocalFiles } from '../../../../../../shared/worktree/removal/at-risk-local-files'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import type { DeleteWorktreeLocalFilesState } from './use-delete-worktree-at-risk-local-files'

/** What to know before deleting: which programs it ends, and which commits were never pushed. */
export function DeleteWorktreeBeforehand({
  targets,
  states
}: {
  targets: readonly Worktree[]
  states: ReadonlyMap<string, DeleteWorktreeLocalFilesState>
}): JSX.Element | null {
  const rows = targets.flatMap((worktree) => {
    const identity = getWorktreeHostIdentity(worktree)
    const state = states.get(identity)
    const files = state?.status === 'complete' ? state.files : undefined
    return files?.running || files?.unpushed?.commits?.length
      ? [{ identity, name: worktree.displayName, files }]
      : []
  })
  if (rows.length === 0) {
    return null
  }
  return (
    <div className="scrollbar-sleek flex max-h-72 min-w-0 flex-col gap-3 overflow-y-auto">
      {rows.map(({ identity, name, files }) => (
        <section key={identity} className="min-w-0 space-y-2" aria-label={name}>
          {targets.length > 1 ? (
            <h3 className="truncate text-[13px] font-medium text-foreground">{name}</h3>
          ) : null}
          <RunningPrograms running={files.running} />
          <UnpushedCommits unpushed={files.unpushed} />
        </section>
      ))}
    </div>
  )
}

function RunningPrograms({
  running
}: {
  running: WorktreeAtRiskLocalFiles['running']
}): JSX.Element | null {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  if (!running) {
    return null
  }
  if (running.names.length === 0) {
    return (
      <DialogWarning>
        {t(
          'worktree.delete.running.unknown',
          "Couldn't tell whether anything is still running here. Deleting ends whatever its terminals run first."
        )}
      </DialogWarning>
    )
  }
  const names = new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(running.names)
  return (
    <DialogWarning>
      {t(
        'worktree.delete.running.names',
        'Still running here: {{names}}. Deleting ends them first.',
        { names }
      )}
      {running.complete
        ? null
        : ` ${t('worktree.delete.running.more', 'Some of its terminals could not be checked.')}`}
    </DialogWarning>
  )
}

function UnpushedCommits({
  unpushed
}: {
  unpushed: WorktreeAtRiskLocalFiles['unpushed']
}): JSX.Element | null {
  const t = useTranslate()
  const commits = unpushed?.commits ?? []
  if (!unpushed || commits.length === 0) {
    return null
  }
  const rest = unpushed.count - commits.length
  const label = t('worktree.delete.unpushed.title', 'Commits not pushed yet')
  return (
    <div className="min-w-0 text-xs">
      <p className="mb-1 text-muted-foreground">{label}</p>
      <ul aria-label={label} className="min-w-0 space-y-0.5">
        {commits.map((commit) => (
          <li key={commit.id} className="flex min-w-0 items-baseline gap-2" title={commit.subject}>
            <code className="shrink-0 font-mono text-[11px] text-muted-foreground">
              {commit.id}
            </code>
            <span className="min-w-0 truncate text-foreground">{commit.subject}</span>
          </li>
        ))}
      </ul>
      {rest > 0 ? (
        <p className="mt-1 text-muted-foreground">
          {t('worktree.delete.unpushed.more', '{{count}} more', { count: rest })}
        </p>
      ) : null}
    </div>
  )
}
