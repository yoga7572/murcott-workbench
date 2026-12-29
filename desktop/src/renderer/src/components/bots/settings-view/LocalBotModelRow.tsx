import { useState } from 'react'
import { Bot as BotIcon } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { CLAUDE_SESSION_OPTION_CATALOG } from '../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotUpdateParams } from '../../../../../shared/rpc-contract/bots-params'
import { SettingsInsetRow } from './BotSettingsRows'

const CLI_DEFAULT = '__cli_default__'

export function LocalBotModelRow({
  bot,
  update,
  disabled
}: {
  bot: Bot
  update: (change: BotUpdateParams['updates']) => Promise<Bot | null>
  disabled: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const label = t('botModel.label', 'Model for next launch')
  const current = bot.launch?.model
  const saved = bot.launch?.options
  const models = CLAUDE_SESSION_OPTION_CATALOG.models.filter(
    ({ options }) =>
      (!saved?.effort || options.some((option) => option.id === 'effort')) &&
      (saved?.fastMode !== 'true' || options.some((option) => option.id === 'fastMode'))
  )
  const choose = async (choice: string): Promise<void> => {
    if (saving || disabled) {
      return
    }
    setSaving(true)
    try {
      await update({ setupEdit: { model: choice === CLI_DEFAULT ? null : choice } })
    } finally {
      setSaving(false)
    }
  }
  return (
    <SettingsInsetRow
      icon={<BotIcon />}
      title={label}
      detail={t('botModel.detail', 'Running sessions keep their current model.')}
      wrapDetail
      wrapEnd="select"
      end={
        <Select
          disabled={disabled || saving}
          value={current ?? CLI_DEFAULT}
          onValueChange={(choice) => void choose(choice)}
        >
          <SelectTrigger aria-label={label} size="xs" className="max-w-40">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={CLI_DEFAULT}>{t('botModel.default', 'CLI default')}</SelectItem>
            {current && !models.some((model) => model.id === current) ? (
              <SelectItem value={current} disabled>
                {current}
              </SelectItem>
            ) : null}
            {models.map((model) => (
              <SelectItem key={model.id} value={model.id}>
                {model.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      }
    />
  )
}
