import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

function formatTerminalSessionCount(count: number, t: Translate): string {
  return t(
    'auto.components.status.bar.resource.manager.terminal.copy.terminalSessionCount',
    '{{count}} terminal sessions',
    { count, defaultValue_one: '{{count}} terminal session' }
  )
}

/** The button's name with how many terminals run; the name alone before the panel has counted them. */
function resourceManagerName(sessionCount: number | null, t: Translate): string {
  if (sessionCount === null) {
    return t('auto.components.status.bar.StatusBar.d1e1a7a6bf', 'Resource Manager')
  }
  return t(
    'auto.components.status.bar.resource.manager.terminal.copy.ariaLabel',
    'Resource Manager, {{sessions}}',
    { sessions: formatTerminalSessionCount(sessionCount, t) }
  )
}

function spaceScanReadyLabel(t: Translate = translate): string {
  return t(
    'auto.components.status.bar.resource.manager.terminal.copy.spaceScanReady',
    'Space scan ready'
  )
}

/** Use stable role IDs for React keys and emphasis flags instead of locale-dependent text matching. */
export type ResourceManagerTooltipLine = {
  id: 'summary' | 'space-scan' | 'sessions-hint'
  text: string
  emphasized: boolean
}

export function getResourceManagerTooltipLines(
  args: {
    sessionCount: number | null
    spaceScanReady: boolean
  },
  t: Translate = translate
): ResourceManagerTooltipLine[] {
  // Why: no memory values while closed; sampling is paused, so any figure here would be stale.
  const lines: ResourceManagerTooltipLine[] = [
    {
      id: 'summary',
      text: resourceManagerName(args.sessionCount, t),
      emphasized: false
    }
  ]

  if (args.spaceScanReady) {
    lines.push({ id: 'space-scan', text: spaceScanReadyLabel(t), emphasized: true })
  }

  lines.push({
    id: 'sessions-hint',
    text:
      args.sessionCount === null
        ? t('resourceManager.openToObserve', 'Open Resources to observe terminal sessions.')
        : args.sessionCount !== null && args.sessionCount > 0
          ? t(
              'auto.components.status.bar.resource.manager.terminal.copy.sessionsGroupedByWorkspace',
              'Terminal sessions are grouped by workspace.'
            )
          : t(
              'auto.components.status.bar.resource.manager.terminal.copy.noTerminalSessions',
              'No terminal sessions yet.'
            ),
    emphasized: false
  })

  return lines
}

export function getResourceManagerAriaLabel(
  args: {
    sessionCount: number | null
    spaceScanReady: boolean
  },
  t: Translate = translate
): string {
  const name = resourceManagerName(args.sessionCount, t)
  return args.spaceScanReady
    ? t(
        'auto.components.status.bar.resource.manager.terminal.copy.nameWithSpaceScan',
        '{{name}}, {{spaceScan}}',
        { name, spaceScan: spaceScanReadyLabel(t) }
      )
    : name
}
