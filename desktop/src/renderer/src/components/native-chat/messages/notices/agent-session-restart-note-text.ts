// Recognize the exact restart notices stored by this host and older servers.

import type { Translate } from '@/i18n/use-translate'
import {
  nativeChatPermissionRestart,
  nativeChatModelRestart
} from '../../../../../../shared/native-chat/transcript/notices/native-chat-notice'
import {
  AGENT_SESSION_RESTART_CONTINUATION_ASKED_NOTE as ASKED,
  AGENT_SESSION_RESTART_CONTINUATION_NOTE as CONTINUED,
  AGENT_SESSION_RESTART_CONTINUATION_REFUSED_NOTE as REFUSED,
  AGENT_SESSION_RESTART_CONTINUATION_UNCONFIRMED_NOTE as UNCONFIRMED,
  AGENT_SESSION_RESTART_NOT_CONNECTED_NOTE as NOT_CONNECTED
} from '../../../../../../shared/agent-session/lifecycle/stopping/agent-session-restart-continuation'
import { nativeChatPermissionModeLabel } from '../../session/options/controls/native-chat-permission-mode-labels'

const WORDS = new Map<string, (t: Translate) => string>([
  [CONTINUED, (t) => t('components.native-chat.notices.restartContinued', ASKED)],
  [REFUSED, (t) => t('components.native-chat.notices.restartContinueRefused', REFUSED)],
  [UNCONFIRMED, (t) => t('components.native-chat.notices.restartContinueUnconfirmed', UNCONFIRMED)],
  [NOT_CONNECTED, (t) => t('components.native-chat.notices.restartNotConnected', NOT_CONNECTED)]
])

/** The restart note in the UI language, or undefined for any other host text. */
export function agentSessionRestartNoteText(text: string, t: Translate): string | undefined {
  const model = nativeChatModelRestart(text)
  if (model !== undefined) {
    return t(
      'resumeModel.notice',
      'Claude Code resumed this conversation with {{model}} requested.',
      {
        model: model || t('botModel.default', 'CLI default')
      }
    )
  }
  const receipt = nativeChatPermissionRestart(text)
  if (!receipt) {
    return WORDS.get(text)?.(t)
  }
  const mode =
    receipt.pick === 'own'
      ? t('components.native-chat.composer.permissionAgentSettings', '{{agent}} settings', {
          agent: 'Claude Code'
        })
      : nativeChatPermissionModeLabel(receipt.pick, t)
  return receipt.continued
    ? t(
        'components.native-chat.notices.permissionRestartContinue',
        'Permissions changed to “{{mode}}”. Claude Code restarted to continue this conversation.',
        { mode }
      )
    : t(
        'components.native-chat.notices.permissionRestart',
        'Permissions changed to “{{mode}}”. Claude Code restarted.',
        { mode }
      )
}
