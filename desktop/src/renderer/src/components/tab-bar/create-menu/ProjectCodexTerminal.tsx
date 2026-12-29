import { TerminalSquare } from 'lucide-react'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { getActiveWorktreeRuntimeEnvironmentId } from '@/components/terminal/workbench/terminal-workspace-model'
import { useTranslate } from '@/i18n/use-translate'
import { createWebRuntimeSessionTerminal } from '@/runtime/hosted-terminals/creation/web-runtime-terminal-creation'
import { useRuntimeEnvironmentCapability } from '@/runtime/rpc/compatibility/use-runtime-environment-capability'

export function ProjectCodexTerminal({
  worktreeId,
  targetGroupId,
  onOpening
}: {
  worktreeId: string
  targetGroupId: string
  onOpening: () => void
}): React.JSX.Element | null {
  const t = useTranslate()
  const environmentId = getActiveWorktreeRuntimeEnvironmentId(worktreeId)
  const available = useRuntimeEnvironmentCapability(
    environmentId,
    'session-tabs.project-codex-terminal.v1'
  )
  if (!environmentId || !available) {
    return null
  }
  return (
    <DropdownMenuItem
      variant="create"
      onSelect={() => {
        onOpening()
        void createWebRuntimeSessionTerminal(
          { worktreeId, environmentId, targetGroupId, projectTerminal: 'codex', activate: true },
          { userAct: true }
        )
      }}
    >
      <TerminalSquare className="size-4" />
      {t('projectCodexTerminal.open', 'New Codex Terminal')}
    </DropdownMenuItem>
  )
}
