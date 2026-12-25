import { toast } from 'sonner'
import { getAgentLabel } from '@/lib/agent-catalog/agent-catalog'
import { translate } from '@/i18n/i18n'
import type { TerminalAgent } from '../../../../shared/agent-status/identity/terminal-agent'

function missingCli(error: unknown): string | null {
  const data = (error as { response?: { error?: { data?: { cliMissing?: unknown } } } } | null)
    ?.response?.error?.data
  return typeof data?.cliMissing === 'string' ? data.cliMissing : null
}

/**
 * The bot's CLI is not on this computer. Stays until the person closes it or the CLI is found: the tab
 * they are left with is a plain shell, which is where one is installed. False for any other failure.
 */
export function sayCliMissing(botId: string, error: unknown, again: () => Promise<unknown>): boolean {
  const agent = missingCli(error)
  if (!agent) {
    return false
  }
  const id = `bot-home-refused:${botId}`
  toast.error(
    translate('bots.errors.cliMissing', '{{cli}} is not installed on this computer.', {
      cli: getAgentLabel(agent as TerminalAgent)
    }),
    {
      id,
      duration: Infinity,
      description: translate(
        'bots.errors.cliMissingFix',
        'This bot speaks through it. Install it, run `{{command}}` in a terminal once to sign in, then try again.',
        { command: agent }
      ),
      action: {
        label: translate('bots.errors.cliMissingAgain', 'Try again'),
        onClick: (event) => {
          // It stays while the CLI is looked for, and goes once the bot has opened.
          event.preventDefault()
          void again().then(
            () => toast.dismiss(id),
            (next: unknown) => sayCliMissing(botId, next, again)
          )
        }
      }
    }
  )
  return true
}
