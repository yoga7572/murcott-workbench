import { useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, Plus } from 'lucide-react'
import { toast } from 'sonner'
import { useAppStore } from '@/store'
import { appStoreActions } from '@/store/actions'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { queueWorkspaceActivationTerminalFocus } from '@/lib/workspace/activation/workspace-activation-terminal-focus'
import { RepoMark } from '@/components/repo/RepoMark'
import { Button } from '@/components/ui/button'
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList
} from '@/components/ui/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { useAddRepoHostSelection } from '@/components/sidebar/project-admission/host-selection/use-add-repo-host-selection'
import { launchAddProjectMenuAction } from '@/components/sidebar/project-admission/menu/launch-add-project-menu-action'
import { useCurrentProject } from './use-current-project'
import { useProjectAttention } from './use-project-attention'
import {
  filterSwitcherProjects,
  hasProjectNamed,
  listProjectNames,
  listSwitcherProjects,
  openSwitcherProject,
  switcherTarget,
  type SwitcherProject
} from './switcher-projects'

const NEW_PROJECT = 'new-project'
const ignoreStep = (): void => {}

function ProjectAttentionDot({ project }: { project: SwitcherProject }): React.JSX.Element | null {
  const t = useTranslate()
  const attention = useProjectAttention(project)
  if (!attention) {
    return null
  }
  const label =
    attention === 'waiting'
      ? t('projectSwitcher.waiting', 'An agent is waiting for you')
      : t('projectSwitcher.finished', 'Something in this project is unread')
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      data-project-attention={attention}
      className={cn(
        'size-2 shrink-0 rounded-full',
        attention === 'waiting' ? 'bg-agent-question' : 'bg-unread'
      )}
    />
  )
}

function ProjectSwitcherList({
  currentKey,
  onLeave
}: {
  currentKey: string | undefined
  onLeave: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const repos = useAppStoreKey('repos')
  const worktreesByRepo = useAppStore(selectWorktreesByRepo)
  const visits = useAppStoreKey('lastVisitedAtByWorktreeId')
  // Read again when the catalog changes, not on every status: rows must not move under the pointer.
  const projects = useMemo(
    () => (repos && worktreesByRepo ? listSwitcherProjects() : []),
    [repos, worktreesByRepo]
  )
  const { selectedHostId } = useAddRepoHostSelection({ isOpen: true, setStep: ignoreStep })
  const shown = filterSwitcherProjects(projects, query)
  const typedName = query.trim()
  const listed = hasProjectNamed(
    projects.map((project) => project.name),
    typedName
  )
  const taken = listed || hasProjectNamed(listProjectNames(), typedName)
  const newName = taken ? '' : typedName

  const createProject = (projectName: string): void => {
    onLeave()
    launchAddProjectMenuAction({
      action: 'create',
      hostId: selectedHostId,
      projectName,
      onOpenEntryRequest: (entryRequest) => appStoreActions.openModal('add-repo', { entryRequest })
    }).catch((error: unknown) =>
      toast.error(error instanceof Error ? error.message : String(error))
    )
  }

  return (
    <Command shouldFilter={false} defaultValue={currentKey}>
      <CommandInput
        variant="picker"
        value={query}
        onValueChange={setQuery}
        placeholder={t('projectSwitcher.filter', 'Find or create a project…')}
      />
      <CommandList label={t('dashboard.sidebar.projects', 'Projects')} className="max-h-80">
        {shown.length > 0 ? (
          <CommandGroup>
            {shown.map((project) => {
              const target = switcherTarget(project, visits)
              const destination = target?.displayName
              return (
                <CommandItem
                  key={project.key}
                  value={project.key}
                  onSelect={() => {
                    onLeave()
                    openSwitcherProject(project)
                  }}
                >
                  <RepoMark repo={project.repo} size="sm" />
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate">{project.name}</span>
                    {destination && destination !== project.name ? (
                      <span className="truncate text-xs text-muted-foreground" title={destination}>
                        {destination}
                      </span>
                    ) : null}
                  </span>
                  <ProjectAttentionDot project={project} />
                  {project.key === currentKey ? (
                    <Check className="ml-auto size-3.5 text-foreground" />
                  ) : null}
                </CommandItem>
              )
            })}
          </CommandGroup>
        ) : null}
        {newName ? (
          <CommandGroup className={shown.length > 0 ? 'border-t border-border' : undefined}>
            <CommandItem
              value={NEW_PROJECT}
              disabled={!selectedHostId}
              onSelect={() => createProject(newName)}
            >
              <Plus className="size-3.5 text-muted-foreground" />
              <span className="min-w-0 truncate">
                {t('projectSwitcher.create', 'New project “{{name}}”…', { name: newName })}
              </span>
            </CommandItem>
          </CommandGroup>
        ) : null}
        {taken && !listed ? (
          <p role="status" className="px-3 py-4 text-center text-xs text-muted-foreground">
            {t(
              'projectSwitcher.notShown',
              'There is already a project named “{{name}}”. The sidebar is not showing it.',
              { name: typedName }
            )}
          </p>
        ) : null}
        {shown.length === 0 && !typedName ? (
          <p className="px-3 py-4 text-center text-xs text-muted-foreground">
            {t('auto.components.new.workspace.ProjectCombobox.noProjects', 'No projects yet.')}
          </p>
        ) : null}
      </CommandList>
    </Command>
  )
}

/** A terminal leaves the keyboard to a text box when it comes up, so the list's own box has to pass it on. */
function focusTerminalInFront(): void {
  const { activeWorktreeId } = useAppStore.getState()
  if (activeWorktreeId) {
    // It gives up by itself when a dialog is open or something else is in front.
    queueWorkspaceActivationTerminalFocus(activeWorktreeId, { primaryTabId: null })
  }
}

/** The project in front, top left; pressing it lists the others to go to by typing. */
export function ProjectSwitcher(): React.JSX.Element {
  const t = useTranslate()
  const { project, workspaceId } = useCurrentProject()
  const [open, setOpen] = useState(false)
  // Going to another workspace, by Cmd+1…9 or a notification too, puts the list away for good.
  const [workspaceInFront, setWorkspaceInFront] = useState(workspaceId)
  if (workspaceInFront !== workspaceId) {
    setWorkspaceInFront(workspaceId)
    setOpen(false)
  }
  // Closed by Escape, the button or a press elsewhere; any other close is on the way somewhere.
  const dismissedRef = useRef(false)
  const name = project?.name ?? t('projectSwitcher.none', 'Choose a project')

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        dismissedRef.current = !next
        setOpen(next)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="strip-icon"
          size="strip-pill"
          // No project mark: a narrow sidebar has room for the name or the mark, not both.
          className="max-w-full min-w-0 shrink justify-start gap-1 overflow-hidden px-1.5"
          aria-label={t('projectSwitcher.label', 'Switch project: {{name}}', { name })}
          title={name}
        >
          <span className="min-w-0 truncate">{name}</span>
          <ChevronDown className="size-3 shrink-0 opacity-60" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        tone="panel"
        // No fade out: until it is gone the box would still take what is typed for the terminal.
        className="w-72 max-w-(--radix-popover-content-available-width) data-[state=closed]:animate-none!"
        onCloseAutoFocus={(event) => {
          if (dismissedRef.current) {
            return
          }
          event.preventDefault()
          focusTerminalInFront()
        }}
      >
        <ProjectSwitcherList currentKey={project?.key} onLeave={() => setOpen(false)} />
      </PopoverContent>
    </Popover>
  )
}
