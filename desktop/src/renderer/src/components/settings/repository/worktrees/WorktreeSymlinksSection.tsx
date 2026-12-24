import { Link2 } from 'lucide-react'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { getRepositoryGitWorktreeSearchMetadata } from './repository-git-worktree-search-entries'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import {
  AddSharedPathButton,
  SharedPathChips,
  useSharedPathsEditor,
  type UpdateRepo
} from './shared-paths-editor'

type WorktreeSymlinksSectionProps = {
  repo: Repo
  updateRepo: UpdateRepo
}

export function WorktreeSymlinksSection({
  repo,
  updateRepo
}: WorktreeSymlinksSectionProps): React.JSX.Element {
  const t = useTranslate()
  const [sharedPathsSearch] = getRepositoryGitWorktreeSearchMetadata(repo, t).sharedPaths
  const editor = useSharedPathsEditor(repo, updateRepo)
  const { paths, saveFailed } = editor

  return (
    <SearchableSetting
      title={t(
        'auto.components.settings.WorktreeSymlinksSection.a995ebf5ab',
        'Worktree shared paths'
      )}
      description={t(
        'auto.components.settings.WorktreeSymlinksSection.b07ef5a8b6',
        'Paths to materialize from the primary checkout into newly created worktrees.'
      )}
      keywords={sharedPathsSearch.keywords}
    >
      <SettingsGroup
        wrapAction
        title={t(
          'auto.components.settings.WorktreeSymlinksSection.a995ebf5ab',
          'Worktree shared paths'
        )}
        description={t(
          'auto.components.settings.WorktreeSymlinksSection.7ff265071d',
          'On macOS, new worktrees copy these paths using APFS clones when possible. Otherwise, they link to the primary checkout.'
        )}
        action={<AddSharedPathButton editor={editor} />}
      >
        {paths.length === 0 ? (
          <div className="py-4 text-sm text-muted-foreground">
            {t(
              'auto.components.settings.WorktreeSymlinksSection.31ebab5403',
              'No shared paths configured for this repository.'
            )}
          </div>
        ) : (
          <div className="py-4">
            <div className="flex items-start gap-3">
              <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg border border-border/50 bg-muted/30">
                <Link2 className="size-4 text-muted-foreground" />
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <h4 className="text-sm font-medium">
                    {t(
                      'auto.components.settings.WorktreeSymlinksSection.b814c618e2',
                      'Linked paths'
                    )}
                  </h4>
                  <span className="text-[11px] text-muted-foreground">
                    {paths.length === 1
                      ? t('auto.components.settings.WorktreeSymlinksSection.9ea912d811', '1 path')
                      : t(
                          'auto.components.settings.WorktreeSymlinksSection.d72ba8dc68',
                          '{{value0}} paths',
                          { value0: paths.length }
                        )}
                  </span>
                </div>
                <SharedPathChips editor={editor} />
              </div>
            </div>
          </div>
        )}
        {saveFailed ? (
          <p role="alert" className="px-4 pb-3 text-xs text-destructive">
            {t('sessionHistory.settings.saveError', 'Could not save. Try again.')}
          </p>
        ) : null}
      </SettingsGroup>
    </SearchableSetting>
  )
}
