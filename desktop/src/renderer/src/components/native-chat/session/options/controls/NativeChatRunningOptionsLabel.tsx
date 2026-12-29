import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import { modelHasNoEffortLevels } from '../../../../../../../shared/agent-session/options/agent-session-option-catalog'
import { unlistedModelLabel } from '../../../../../../../shared/agent-session/options/model-catalog/model-id-label'
import type { RunningSessionOptions } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import { nativeChatSessionChoiceLabel } from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-labels'
import { sayNativeChatSessionOptionTranslated } from './native-chat-session-option-labels-text'

/** Switching in the terminal may produce no event until the next tool call or reply. */
export function NativeChatRunningOptionsLabel({
  running,
  agent = 'claude'
}: {
  running: RunningSessionOptions
  agent?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  useUiLanguageRevision()
  const { model, effort } = running
  // An effort says nothing without the model it belongs to.
  if (!model) {
    return null
  }
  const name = unlistedModelLabel(agent, model)
  const level =
    effort && !modelHasNoEffortLevels(agent, model)
      ? nativeChatSessionChoiceLabel(
          { value: effort, label: effort },
          sayNativeChatSessionOptionTranslated,
          'effort'
        )
      : null
  const label = level ? `${name} · ${level}` : name
  return (
    <span
      data-native-chat-running-options
      title={
        level
          ? t(
              'components.native-chat.composer.runningModelEffort',
              'Model: {{model}}, effort: {{effort}}',
              {
                model: name,
                effort: level
              }
            )
          : t('components.native-chat.composer.runningModel', 'Model: {{model}}', { model: name })
      }
      className="inline-flex h-7 max-w-56 items-center px-1.5 text-xs text-muted-foreground"
    >
      <span className="truncate">
        {t('components.native-chat.composer.lastReportedOptions', 'Last reported: {{label}}', {
          label
        })}
      </span>
    </span>
  )
}
