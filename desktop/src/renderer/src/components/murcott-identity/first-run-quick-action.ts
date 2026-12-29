import { Cat } from 'lucide-react'
import type { CmdJQuickAction } from '@/components/cmd-j/quick-actions'
import { translate } from '@/i18n/i18n'

export function getFirstRunQuickAction(): CmdJQuickAction {
  return {
    id: 'meet-murcott',
    kind: 'action',
    title: translate('identity.action.title', 'Meet Murcott'),
    description: translate(
      'identity.action.description',
      'Play the first run again: the cat, then the four cards.'
    ),
    icon: Cat,
    verbKeywords: [
      translate('identity.action.verbs.firstRun', 'first run'),
      translate('identity.action.verbs.welcome', 'welcome'),
      translate('identity.action.verbs.cat', 'cat')
    ],
    isAvailable: () => ({ available: true }),
    run: async () => {
      const { openFirstRun } = await import('./open-first-run')
      openFirstRun()
      return { status: 'ok' }
    }
  }
}
