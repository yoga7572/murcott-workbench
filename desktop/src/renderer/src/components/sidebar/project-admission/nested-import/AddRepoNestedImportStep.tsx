import { useId, useState, type Dispatch, type SetStateAction } from 'react'
import { CircleStop, Loader2 } from 'lucide-react'
import { DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { NestedRepoChecklist } from '@/components/repo/NestedRepoChecklist'
import type {
  NestedRepoScanResult,
  ProjectGroupImportMode
} from '../../../../../../shared/project/groups/project-group-types'
import { NestedRepoScanLimitNotice } from '../../../repo/NestedRepoScanLimitNotice'
import { getRuntimePathBasename } from '../../../../../../shared/file-access/cross-platform-path'
import { useTranslate } from '@/i18n/use-translate'

type AddRepoNestedImportStepProps = {
  scan: NestedRepoScanResult
  groupName: string
  selectedPaths: Set<string>
  isAdding: boolean
  scanInProgress: boolean
  onGroupNameChange: (value: string) => void
  onSelectedPathsChange: Dispatch<SetStateAction<Set<string>>>
  onImport: (mode: ProjectGroupImportMode) => void
  onOpenAsFolder: () => void
  onStopScan: () => void
}

export function AddRepoNestedImportStep({
  scan,
  groupName,
  selectedPaths,
  isAdding,
  scanInProgress,
  onGroupNameChange,
  onSelectedPathsChange,
  onImport,
  onOpenAsFolder,
  onStopScan
}: AddRepoNestedImportStepProps): React.JSX.Element {
  const t = useTranslate()
  const folderName = getRuntimePathBasename(scan.selectedPath) || scan.selectedPath
  const groupNameInputId = useId()
  const [pendingImportMode, setPendingImportMode] = useState<
    'folder' | ProjectGroupImportMode | null
  >(null)
  const noRepositoriesSelected = selectedPaths.size === 0
  const showOpenAsFolderSpinner = isAdding && pendingImportMode === 'folder'
  const showSeparateSpinner = isAdding && pendingImportMode === 'separate'

  const [prevIsAdding, setPrevIsAdding] = useState(isAdding)
  if (prevIsAdding !== isAdding) {
    setPrevIsAdding(isAdding)
    if (!isAdding) {
      setPendingImportMode(null)
    }
  }

  const handleImport = (mode: ProjectGroupImportMode): void => {
    setPendingImportMode(mode)
    onImport(mode)
  }
  const handleOpenAsFolder = (): void => {
    setPendingImportMode('folder')
    onOpenAsFolder()
  }
  const foundSentence = t(
    'auto.components.sidebar.AddRepoNestedImportStep.foundRepositories',
    'Found {{count}} repositories in {{path}}.',
    {
      count: scan.repos.length,
      path: scan.selectedPath,
      defaultValue_one: 'Found {{count}} repository in {{path}}.'
    }
  )

  return (
    <>
      <DialogHeader>
        <DialogTitle>
          {t(
            'auto.components.sidebar.AddRepoNestedImportStep.openFolderTitle',
            'Open this folder?'
          )}
        </DialogTitle>
        <div className="flex min-w-0 items-center gap-1.5">
          {scanInProgress ? <AddRepoNestedImportStopButton onStopScan={onStopScan} /> : null}
          <DialogDescription className="min-w-0 truncate">
            {scanInProgress
              ? t(
                  'auto.components.sidebar.AddRepoNestedImportStep.24eda6c8b2',
                  'Scanning... {{value0}}',
                  { value0: foundSentence }
                )
              : foundSentence}
          </DialogDescription>
        </div>
      </DialogHeader>

      <div className="flex min-h-0 min-w-0 max-w-full flex-col gap-3 overflow-hidden pt-1">
        <NestedRepoChecklist
          scan={scan}
          selectedPaths={selectedPaths}
          onSelectedPathsChange={onSelectedPathsChange}
          disabled={isAdding || scanInProgress}
          className="flex-1"
        />
        {scanInProgress || scan.truncated || scan.timedOut || scan.stopped ? (
          <NestedRepoScanLimitNotice scan={scan} />
        ) : null}
        <p className="shrink-0 text-xs text-muted-foreground">
          {t(
            'auto.components.sidebar.AddRepoNestedImportStep.openFolderDescription',
            'Open as Folder makes the whole folder one project, with its files, search and terminals. The repositories checked above can also be added as projects of their own; do that to use Git in them.'
          )}
        </p>
        <div className="min-w-0 shrink-0 space-y-1">
          <div className="flex shrink-0 items-center gap-1">
            <Label htmlFor={groupNameInputId} className="text-[11px] text-muted-foreground">
              {t(
                'auto.components.sidebar.AddRepoNestedImportStep.projectNameLabel',
                'Project name'
              )}
            </Label>
          </div>
          <Input
            id={groupNameInputId}
            aria-label={t(
              'auto.components.sidebar.AddRepoNestedImportStep.projectNameLabel',
              'Project name'
            )}
            value={groupName}
            onChange={(event) => onGroupNameChange(event.target.value)}
            disabled={isAdding || scanInProgress}
            className="h-9 min-w-0"
            placeholder={folderName}
          />
        </div>
        <div className="flex shrink-0 flex-wrap justify-end gap-2">
          <Button
            onClick={() => handleImport('separate')}
            disabled={isAdding || scanInProgress || noRepositoriesSelected}
            variant="outline"
          >
            {showSeparateSpinner ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('auto.components.sidebar.AddRepoNestedImportStep.aa0247680d', 'Import separately')}
          </Button>
          <Button onClick={handleOpenAsFolder} disabled={isAdding || scanInProgress}>
            {showOpenAsFolderSpinner ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('auto.components.sidebar.AddRepoNestedImportStep.e52454b7f6', 'Open as Folder')}
          </Button>
        </div>
      </div>
    </>
  )
}

export function AddRepoNestedImportStopButton({
  onStopScan
}: {
  onStopScan: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          className="group text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:bg-destructive/10 focus-visible:text-destructive focus-visible:ring-destructive/40"
          aria-label={t('auto.components.sidebar.AddRepoNestedImportStep.2f8298f3c3', 'Stop scan')}
          onClick={onStopScan}
        >
          <Loader2 className="size-3.5 animate-spin text-annotation-highlight group-hover:hidden group-focus-visible:hidden" />
          <CircleStop className="hidden size-3.5 group-hover:block group-focus-visible:block" />
        </Button>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4}>
        {t(
          'auto.components.sidebar.AddRepoNestedImportStep.496f68cf8c',
          'Scanning repositories. Click to stop.'
        )}
      </TooltipContent>
    </Tooltip>
  )
}
