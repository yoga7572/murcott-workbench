import { Bot as BotIcon, Shield } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import { unlistedModelLabel } from '../../../../../shared/agent-session/options/model-catalog/model-id-label'
import type { Bot } from '../../../../../shared/bot-types'
import { useBotPermissionRowValue } from '../../settings/bots/BotGeneralSettings'
import { botAgentLabel } from '../bot-presentation'
import type { BotSettingsPage } from './bot-settings-place'
import { SettingsInsetRow } from './BotSettingsRows'

/** What the bot's CLI is started with: its agent and model, and its permissions. */
export function BotSetupRows({
  bot,
  computer,
  open
}: {
  bot: Bot
  computer: string
  open: (page: BotSettingsPage) => void
}): React.JSX.Element {
  const t = useTranslate()
  const agent = botAgentLabel(bot.agent)
  const model = bot.launch?.model && unlistedModelLabel(bot.agent, bot.launch.model)
  const permissionValue = useBotPermissionRowValue(bot, computer)
  return (
    <>
      <SettingsInsetRow
        icon={<BotIcon />}
        title={t('bots.settingsView.agent', 'Agent and model')}
        value={model ? `${agent} · ${model}` : agent}
        page="agent"
        onOpen={() => open('agent')}
      />
      <SettingsInsetRow
        icon={<Shield />}
        title={t('settings.bots.permissions', 'Permissions')}
        value={permissionValue}
        page="permissions"
        onOpen={() => open('permissions')}
      />
    </>
  )
}
