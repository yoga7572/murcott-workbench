import type { ReactNode } from 'react'
import { FolderOpen } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import type { CliCheck } from './use-cli-check'

/** What the host can look for today (core/agent/cli.mjs, KNOWN); the others are said to be unchecked. */
const LOOKED_FOR = new Set(['claude'])
const CLIS = [
  { id: 'claude', name: 'Claude Code' },
  { id: 'codex', name: 'Codex' }
] as const
const ROW = 'flex min-h-13.5 shrink-0 items-center justify-between gap-3 px-4 text-sm'

type Project = { id: string; name: string }

function StepText({ title, children }: { title: string; children: ReactNode }): React.JSX.Element {
  return (
    <div className="shrink-0">
      <h2 className="text-xl font-bold">{title}</h2>
      <p className="pt-2.5 text-sm text-muted-foreground">{children}</p>
    </div>
  )
}

export function ProjectStep({
  projects,
  onNeedOwner
}: {
  projects: readonly Project[]
  onNeedOwner?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <StepText title={t('identity.project.title', 'Choose a project folder')}>
        {t('identity.project.body', 'Your CLIs work in the folder you choose.')}
      </StepText>
      <div className="scrollbar-sleek flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto py-5">
        {projects.length > 0 ? (
          <ul
            aria-label={t('identity.project.list', 'Projects in Murcott')}
            className="flex flex-col gap-2"
          >
            {projects.map(({ id, name }) => (
              <li key={id} data-look="pane" className={ROW}>
                <span className="truncate">{name}</span>
              </li>
            ))}
          </ul>
        ) : null}
        <Button
          type="button"
          variant="outline"
          className="h-10.5 w-full shrink-0"
          onClick={() => {
            onNeedOwner?.()
            appStoreActions.openModal('add-repo')
          }}
        >
          <FolderOpen className="size-4" />
          {t('identity.project.choose', 'Choose folder…')}
        </Button>
      </div>
    </>
  )
}

export function CliStep({
  check,
  onCheckAgain
}: {
  check: CliCheck
  onCheckAgain: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const said = (id: string): string => {
    if (!LOOKED_FOR.has(id)) {
      return t('identity.cli.notLookedFor', 'Not checked yet')
    }
    if (check.kind !== 'answered') {
      return check.kind === 'checking'
        ? t('identity.cli.checking', 'Checking…')
        : t('identity.cli.unknown', 'Unknown')
    }
    return check.found.includes(id)
      ? t('identity.cli.found', 'Installed')
      : t('identity.cli.missing', 'Not found')
  }
  return (
    <>
      <StepText title={t('identity.cli.title', 'CLIs on this machine')}>
        {t(
          'identity.cli.body',
          'Murcott only looks for them. Signing in stays between you and each CLI.'
        )}
      </StepText>
      <div className="flex min-h-0 flex-1 flex-col gap-2 py-5">
        <ul className="flex flex-col gap-2">
          {CLIS.map(({ id, name }) => (
            <li key={id} data-look="pane" className={ROW}>
              <span>{name}</span>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                {check.kind === 'checking' && LOOKED_FOR.has(id) ? <LoadingSpinner /> : null}
                {said(id)}
              </span>
            </li>
          ))}
        </ul>
        <p className="pt-1 text-xs text-muted-foreground" role="status">
          {check.kind === 'unavailable'
            ? t(
                'identity.cli.unavailable',
                'The terminal backend is not running, so the machine could not be checked.'
              )
            : t('identity.cli.noVersion', 'Versions are not shown yet.')}
        </p>
        <Button
          type="button"
          variant="ghost-muted"
          size="sm"
          className="self-start"
          disabled={check.kind === 'checking'}
          onClick={onCheckAgain}
        >
          {t('identity.cli.again', 'Check again')}
        </Button>
      </div>
    </>
  )
}

export function DoneStep({ hasProject }: { hasProject: boolean }): React.JSX.Element {
  const t = useTranslate()
  return (
    <StepText title={t('identity.done.title', 'That is all')}>
      {hasProject
        ? t('identity.done.withProject', 'Open a project on the left to start.')
        : t(
            'identity.done.withoutProject',
            'No project yet. You can add one from the left at any time.'
          )}
    </StepText>
  )
}
