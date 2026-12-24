import { toast } from 'sonner'
import type { CliInstallStatus } from '../../../../../shared/cli/cli-install-types'
import { translate } from '@/i18n/i18n'
import { formatCliUserFacingDetail } from '@/lib/cli/cli-user-facing-detail'

type EnsureMurcottCliAvailableOptions = {
  onStatusChange?: (status: CliInstallStatus) => void
  registrationPromptDelayMs?: number
}

export function isMurcottCliAvailableOnPath(status: CliInstallStatus | null | undefined): boolean {
  return status?.state === 'installed' && status.pathConfigured === true
}

export async function ensureMurcottCliAvailableForAgentSkillTerminal({
  onStatusChange,
  registrationPromptDelayMs = 700
}: EnsureMurcottCliAvailableOptions = {}): Promise<CliInstallStatus | null> {
  try {
    const status = await window.api.cli.getInstallStatus()
    onStatusChange?.(status)

    if (!status.supported) {
      showCliPrerequisiteWarning(status)
      return status
    }

    if (status.pathConfigured === null) {
      showCliPrerequisiteWarning(status)
      return status
    }

    if (status.state !== 'installed' || status.pathConfigured === false) {
      // Show app context before macOS can immediately present its native authorization prompt.
      await showMurcottCliRegistrationPromptToast(registrationPromptDelayMs)
      const next = await window.api.cli.install()
      onStatusChange?.(next)
      showCliPrerequisiteWarning(next)
      return next
    }

    return status
  } catch (error) {
    toast.error(
      error instanceof Error
        ? formatCliUserFacingDetail(error.message) || error.message
        : translate(
            'auto.lib.agent.skill.cli.prerequisite.8d6eedf97e',
            'Failed to register the Murcott CLI in PATH.'
          )
    )
    return null
  }
}

async function showMurcottCliRegistrationPromptToast(delayMs = 700): Promise<void> {
  toast.message(
    translate(
      'auto.lib.agentSkillCliPrerequisite.registrationToastTitle',
      'Murcott needs to register its CLI on PATH.'
    ),
    {
      description: translate(
        'auto.lib.agentSkillCliPrerequisite.registrationToastDescription',
        'Approve the system prompt so skill setup can use the Murcott CLI command.'
      )
    }
  )
  await delay(delayMs)
}

function delay(ms: number): Promise<void> {
  if (ms <= 0) {
    return Promise.resolve()
  }
  return new Promise((resolve) => window.setTimeout(resolve, ms))
}

function showCliPrerequisiteWarning(status: CliInstallStatus): void {
  if (!status.supported) {
    toast.warning(
      translate(
        'auto.lib.agent.skill.cli.prerequisite.2db0bd7515',
        'Murcott CLI registration is unavailable'
      ),
      {
        description:
          formatCliUserFacingDetail(status.detail) ||
          translate(
            'auto.lib.agent.skill.cli.prerequisite.15cbedc3e3',
            'Install the Murcott CLI before running agent skill setup.'
          )
      }
    )
    return
  }

  if (status.state !== 'installed') {
    toast.warning(
      translate(
        'auto.lib.agent.skill.cli.prerequisite.e99d7dc36f',
        'Murcott CLI registration needs attention'
      ),
      {
        description:
          formatCliUserFacingDetail(status.detail) ||
          translate(
            'auto.lib.agent.skill.cli.prerequisite.15cbedc3e3',
            'Install the Murcott CLI before running agent skill setup.'
          )
      }
    )
    return
  }

  if (status.pathConfigured === null) {
    toast.warning(
      translate(
        'auto.lib.agent.skill.cli.prerequisite.windowsPathUnknown',
        'Murcott could not check your Windows user PATH'
      ),
      {
        description:
          formatCliUserFacingDetail(status.detail) ||
          translate(
            'auto.lib.agent.skill.cli.prerequisite.refreshCliRegistration',
            'Refresh CLI registration status and try again.'
          )
      }
    )
    return
  }

  if (status.pathConfigured === false) {
    // Installer shells must resolve the Murcott CLI for agent skill affordances to work.
    toast.warning(
      translate(
        'auto.lib.agent.skill.cli.prerequisite.79371593b0',
        'Murcott CLI is not visible on PATH yet'
      ),
      {
        description:
          formatCliUserFacingDetail(status.detail) ||
          translate(
            'auto.lib.agent.skill.cli.prerequisite.0f116999f1',
            'Restart your shell or add the Murcott CLI directory to PATH before setup.'
          )
      }
    )
  }
}
