import { Button } from '@/components/ui/button'
import { RailPage, RailPageBody } from '@/components/rail-page/RailPage'
import { RailPageHeader } from '@/components/rail-page/RailPageHeader'
import { useTranslate } from '@/i18n/use-translate'
import { appStoreActions } from '@/store/actions'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectRepoByIdForActiveWorkspace } from '@/store/repos/active-workspace-repository'
import {
  getRepoExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { ProjectTasks } from './ProjectTasks'
import { TasksPageMessage } from './TasksPageMessage'

function ChooseProject(): React.JSX.Element {
  const t = useTranslate()
  const repos = useAppStoreKey('repos')
  if (repos.length === 0) {
    return (
      <TasksPageMessage>
        {t(
          'components.murcottTasks.page.noProjects',
          'Add a project first. Tasks belong to a project.'
        )}
      </TasksPageMessage>
    )
  }
  return (
    <TasksPageMessage>
      {t('components.murcottTasks.page.chooseProject', 'Choose a project to see its tasks.')}
      <span className="mt-3 flex flex-wrap justify-center gap-2">
        {repos.map((repo) => (
          <Button
            key={`${getRepoExecutionHostId(repo)}:${repo.id}`}
            size="sm"
            variant="outline"
            onClick={() => appStoreActions.setActiveRepo(repo.id)}
          >
            {repo.displayName}
          </Button>
        ))}
      </span>
    </TasksPageMessage>
  )
}

/** The task line of the selected project. Whatever opened the page, it shows that project. */
export default function MurcottTasksPage(): React.JSX.Element {
  const t = useTranslate()
  const repo = useAppStoreFields(
    ['repos', 'activeRepoId', 'activeWorkspaceExecutionHostId'],
    (state) =>
      selectRepoByIdForActiveWorkspace(state, state.activeRepoId) ??
      (state.repos.length === 1 ? state.repos[0] : null)
  )
  const host = repo ? parseExecutionHostId(getRepoExecutionHostId(repo)) : null
  if (repo && host?.kind === 'runtime') {
    return (
      <ProjectTasks
        key={`${host.environmentId}\n${repo.id}`}
        environmentId={host.environmentId}
        projectId={repo.id}
        projectName={repo.displayName}
      />
    )
  }
  return (
    <RailPage as="main">
      <RailPageHeader title={t('components.murcottTasks.page.title', 'Tasks')} />
      <RailPageBody>
        {repo ? (
          <TasksPageMessage>
            {t('components.murcottTasks.page.unsupported', 'This host has no task line.')}
          </TasksPageMessage>
        ) : (
          <ChooseProject />
        )}
      </RailPageBody>
    </RailPage>
  )
}
