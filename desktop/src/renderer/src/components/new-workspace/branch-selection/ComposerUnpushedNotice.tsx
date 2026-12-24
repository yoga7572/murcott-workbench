import { useEffect, useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { useRepoMap } from '@/store/repos/use-repository-catalog'
import { getRuntimeRepoBaseRefDefault } from '@/runtime/source-control/references/runtime-repo-client'
import { getRepoExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import type { UnpushedBehindBase } from '../../../../../shared/repository/repo-types'

type Answer = { asked: string; unpushed: UnpushedBehindBase | null }
/** A switch made here, so that it is said and can be taken back. */
type Switched = { unpushed: UnpushedBehindBase; from: string | undefined }

const LINE_CLASS = 'text-[11px] leading-4 text-muted-foreground'
const BUTTON_CLASS =
  'cursor-pointer rounded-sm font-medium text-foreground underline underline-offset-2 outline-none hover:no-underline focus-visible:ring-2 focus-visible:ring-ring/50'

/** Says that a workspace starting from a remote branch goes without the local branch's unpushed commits. Key it by repo. */
export function ComposerUnpushedNotice({
  repoId,
  baseBranch,
  onBaseBranchChange
}: {
  repoId: string
  baseBranch: string | undefined
  /** Absent where the chosen source decides the start itself. */
  onBaseBranchChange?: (next: string | undefined) => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const repo = useRepoMap().get(repoId)
  const hostId = repo ? getRepoExecutionHostId(repo) : null
  const startFrom = baseBranch ?? ''
  const asked = JSON.stringify([hostId, startFrom, repo?.worktreeBaseRef ?? ''])
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [switched, setSwitched] = useState<Switched | null>(null)

  useEffect(() => {
    if (!hostId) {
      return
    }
    let current = true
    getRuntimeRepoBaseRefDefault(hostId, repoId, { startFrom })
      .then((result) => {
        if (current) {
          setAnswer({ asked, unpushed: result.unpushed ?? null })
        }
      })
      .catch(() => {
        // The picker beside this one says when the project cannot be read.
      })
    return () => {
      current = false
    }
  }, [asked, hostId, repoId, startFrom])

  if (switched && baseBranch === switched.unpushed.ref) {
    const { branch, count } = switched.unpushed
    return (
      <p role="status" className={LINE_CLASS}>
        {t(
          'components.newWorkspace.unpushed.included',
          'The new worktree now starts from local {{branch}}, with its {{count}} unpushed commits.',
          {
            branch,
            count,
            defaultValue_one:
              'The new worktree now starts from local {{branch}}, with its {{count}} unpushed commit.'
          }
        )}{' '}
        <button
          type="button"
          className={BUTTON_CLASS}
          onClick={() => {
            setSwitched(null)
            onBaseBranchChange?.(switched.from)
          }}
        >
          {t('components.newWorkspace.unpushed.undo', 'Go back to {{base}}', {
            base: switched.unpushed.base
          })}
        </button>
      </p>
    )
  }
  const unpushed = answer?.asked === asked ? answer.unpushed : null
  if (!unpushed) {
    return null
  }
  const { base, branch, count } = unpushed
  return (
    <p role="status" className={LINE_CLASS}>
      {t(
        'components.newWorkspace.unpushed.left',
        'Local {{branch}} has {{count}} commits not pushed yet. The new worktree starts from {{base}} and does not include them.',
        {
          branch,
          base,
          count,
          defaultValue_one:
            'Local {{branch}} has {{count}} commit not pushed yet. The new worktree starts from {{base}} and does not include it.'
        }
      )}{' '}
      {onBaseBranchChange ? (
        <button
          type="button"
          className={BUTTON_CLASS}
          onClick={() => {
            setSwitched({ unpushed, from: baseBranch })
            onBaseBranchChange(unpushed.ref)
          }}
        >
          {t('components.newWorkspace.unpushed.startLocal', 'Start from local {{branch}} instead', {
            branch
          })}
        </button>
      ) : null}
    </p>
  )
}
