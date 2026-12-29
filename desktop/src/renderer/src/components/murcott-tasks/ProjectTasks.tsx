import { useMemo, useState } from 'react'
import { ListChecks, Plus } from 'lucide-react'
import {
  RailPage,
  RailPageBody,
  RailPageNotice,
  RailPageScroll
} from '@/components/rail-page/RailPage'
import {
  RailPageHeader,
  RailPagePrimaryButton,
  RailPageRefreshButton,
  RailPageSecondaryButton
} from '@/components/rail-page/RailPageHeader'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { useTaskLine, type TaskLine } from '@/lib/task-catalog'
import { appStoreActions } from '@/store/actions'
import { NewTaskForm } from './NewTaskForm'
import { CheckCommandsForm, ProjectSetupNotices } from './ProjectSetupNotices'
import { usableSeats } from './SeatSelect'
import type { TaskLineState } from './task-contract'
import { TASK_GROUP_IDS, groupTasks } from './task-groups'
import { TaskLineContext } from './task-line-context'
import { describeTaskReadFailure } from './task-refusal-copy'
import { TaskList } from './TaskList'
import { TaskPane } from './TaskPane'
import { TasksPageMessage } from './TasksPageMessage'

// The page unmounts when another view opens; coming back shows the same task.
const lastSelected = new Map<string, string>()

const canStartTask = (state: TaskLineState): boolean =>
  state.available && state.project.checks.commands.length > 0 && usableSeats(state).length > 0

function Workbench({
  line,
  state,
  selected,
  creating,
  onSelect,
  onCloseForm
}: {
  line: TaskLine
  state: TaskLineState
  selected: string | null
  creating: boolean
  onSelect: (task: string) => void
  onCloseForm: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const groups = useMemo(() => groupTasks(state, line.details), [state, line.details])
  const detail = selected ? line.details.get(selected) : undefined
  if (creating) {
    return (
      <RailPageScroll className="scrollbar-sleek min-h-0 flex-1 overflow-y-auto px-(--rail-page-gutter) py-4">
        <NewTaskForm onCreated={onSelect} onCancel={onCloseForm} />
      </RailPageScroll>
    )
  }
  if (state.tasks.length === 0) {
    return (
      <TasksPageMessage>
        {t(
          'components.murcottTasks.page.empty',
          'No tasks yet. Write what you want done, and a seat will deliver a candidate for you to judge.'
        )}
      </TasksPageMessage>
    )
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 @max-[40rem]/rail-page:flex-col">
      <RailPageScroll className="scrollbar-sleek w-80 shrink-0 overflow-y-auto border-r border-border @max-[40rem]/rail-page:max-h-56 @max-[40rem]/rail-page:w-full @max-[40rem]/rail-page:border-r-0 @max-[40rem]/rail-page:border-b">
        <TaskList groups={groups} selected={selected} onSelect={onSelect} />
      </RailPageScroll>
      {detail ? (
        <TaskPane key={detail.task.id} detail={detail} />
      ) : (
        <TasksPageMessage>
          {line.status === 'failed'
            ? t('components.murcottTasks.page.taskUnread', 'This task could not be read.')
            : t('components.murcottTasks.page.loading', 'Reading the tasks…')}
        </TasksPageMessage>
      )}
    </div>
  )
}

export function ProjectTasks({
  environmentId,
  projectId,
  projectName
}: {
  environmentId: string
  projectId: string
  projectName: string
}): React.JSX.Element {
  const t = useTranslate()
  const memory = `${environmentId}\n${projectId}`
  const [chosen, setChosen] = useState(() => lastSelected.get(memory) ?? null)
  const [creating, setCreating] = useState(false)
  const [editingChecks, setEditingChecks] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const line = useTaskLine(environmentId, projectId, chosen)
  const { state, reload } = line
  const known = state?.tasks.some((task) => task.id === chosen) === true
  if (state && !known && state.tasks.length > 0) {
    // Picked once and kept: a task must not change under the person because another one moved.
    const groups = groupTasks(state, line.details)
    const first = TASK_GROUP_IDS.flatMap((group) => groups[group])[0]
    setChosen(first?.task.id ?? null)
  }
  const context = useMemo(
    () => (state ? { project: { environmentId, projectId }, state, reload } : null),
    [environmentId, projectId, state, reload]
  )
  const select = (task: string): void => {
    lastSelected.set(memory, task)
    setChosen(task)
    setCreating(false)
  }
  const refresh = async (): Promise<void> => {
    setRefreshing(true)
    await reload()
    setRefreshing(false)
  }
  const title = t('components.murcottTasks.page.title', 'Tasks')
  const newTask = t('components.murcottTasks.new.title', 'New task')
  const editChecks = t('components.murcottTasks.setup.edit', 'Check commands')
  const configured = state?.available && state.project.checks.commands.length > 0

  return (
    <RailPage as="main">
      <RailPageHeader
        title={title}
        count={state && state.tasks.length > 0 ? state.tasks.length : null}
        meta={projectName}
        close={{
          label: t('components.murcottTasks.page.close', 'Close Tasks'),
          tooltip: t('components.murcottTasks.page.close', 'Close Tasks'),
          onClose: () => appStoreActions.closeTaskPage()
        }}
        actions={
          line.status === 'unsupported' ? null : (
            <>
              <RailPageRefreshButton
                label={t('components.murcottTasks.page.refresh', 'Refresh tasks')}
                busy={refreshing || line.status === 'loading'}
                onRefresh={() => void refresh()}
              />
              {configured ? (
                <RailPageSecondaryButton
                  icon={<ListChecks className="size-4" />}
                  label={editChecks}
                  aria-label={editChecks}
                  aria-expanded={editingChecks}
                  onClick={() => setEditingChecks((shown) => !shown)}
                />
              ) : null}
              <RailPagePrimaryButton
                icon={<Plus className="size-4" />}
                label={newTask}
                aria-label={newTask}
                disabled={!state || !canStartTask(state) || creating || editingChecks}
                onClick={() => setCreating(true)}
              />
            </>
          )
        }
      />
      {line.status === 'failed' ? (
        <RailPageNotice>
          <p role="alert" className="text-sm wrap-anywhere text-destructive">
            {describeTaskReadFailure(t, line.error)}{' '}
            <Button
              variant="link-underlined"
              size="inlineText"
              disabled={refreshing}
              onClick={() => void refresh()}
            >
              {t('components.murcottTasks.page.readAgain', 'Read again')}
            </Button>
          </p>
        </RailPageNotice>
      ) : null}
      <RailPageBody>
        {line.status === 'unsupported' ? (
          <TasksPageMessage>
            {t('components.murcottTasks.page.unsupported', 'This host has no task line.')}
          </TasksPageMessage>
        ) : null}
        {line.status === 'loading' ? (
          <TasksPageMessage>
            {t('components.murcottTasks.page.loading', 'Reading the tasks…')}
          </TasksPageMessage>
        ) : null}
        {context && state ? (
          <TaskLineContext.Provider value={context}>
            {configured && editingChecks ? (
              <RailPageNotice>
                <CheckCommandsForm onClose={() => setEditingChecks(false)} />
              </RailPageNotice>
            ) : null}
            {state.setup.length > 0 ? (
              <RailPageNotice>
                <ProjectSetupNotices />
              </RailPageNotice>
            ) : null}
            {state.available ? (
              <Workbench
                line={line}
                state={state}
                selected={chosen}
                creating={creating}
                onSelect={select}
                onCloseForm={() => setCreating(false)}
              />
            ) : null}
          </TaskLineContext.Provider>
        ) : null}
      </RailPageBody>
    </RailPage>
  )
}
