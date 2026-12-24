import { useNativeChatUsageLimitAutoContinue } from '@/components/native-chat/usage/use-native-chat-usage-limit-auto-continue'
import { useCallback, useId, useMemo } from 'react'
import { Play } from 'lucide-react'
import { useNativeChatViewGuard } from '../pane/ownership/native-chat-view-memory'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'

import { wslHostDistroForTarget } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { StructuredAgentSessionPendingSend } from '@/components/native-chat/session/structured/delivery/structured-agent-session-pending-sends'
import { callStructuredAgentSession } from '@/runtime/native-chat/requests/structured-agent-session-call'
import { useStructuredAgentSessionHostCapabilityState } from '@/runtime/native-chat/host-capabilities/structured-agent-session-host-capability'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { AgentJournalRenderItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../../../../../shared/agent-session/agent-session-wire'
import type { AgentJournalCardSubmission } from '../../../../../shared/agent-session/requests/agent-session-queued-submission'
import { latestNativeChatMurcottStopCut } from '../../../../../shared/native-chat/transcript/continuation/native-chat-murcott-stop-cut'
import { rowsBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  latestNativeChatTurnItemIdSinceSend,
  latestNativeChatUsageLimitCut,
  latestUnresolvedNativeChatUsageLimitCut
} from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { AGENT_SESSION_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/lifecycle/stopping/agent-session-continue-interrupted-capability'
import {
  failNativeChatInterruptedContinue,
  nativeChatInterruptedContinueState,
  NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT,
  nativeChatInterruptedContinueAccepted
} from '../../../../../shared/native-chat/transcript/continuation/native-chat-interrupted-continue'
import type { NativeChatMurcottStopView } from '@/components/native-chat/messages/notices/native-chat-murcott-stop-context'
import { useStructuredAgentSessionHostLabel } from '@/components/native-chat/pane/ownership/use-structured-agent-session-host-label'
import { useNativeChatTargetRestartResuming } from '@/components/native-chat-recovery/offers/native-chat-restart-runtimes'
import { useNativeChatLaunchResumePending } from '@/components/native-chat-recovery/offers/native-chat-launch-resume-decision'
import type { NativeChatComposerNoticeContent } from '@/components/native-chat/composer/controls/native-chat-composer-notice'
import type { NativeChatStructuredComposerTransport } from '@/components/native-chat/composer/submit/native-chat-structured-composer-transport'

export type NativeChatInterruptedContinuation = {
  /** Host identity and continuation availability for the cut’s transcript row. */
  view: NativeChatMurcottStopView
  /** Show a failed Continue until retry, dismissal or continuation from any client. */
  continueError: (NativeChatComposerNoticeContent & { onDismiss: () => void }) | null
}

/** Offer continuation on the latest uncontinued stop cut; older hosts without this operation use ordinary sends. */
export function useNativeChatInterruptedContinuation(input: {
  target: RuntimeClientTarget
  sessionId: string
  journalItems: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalCardSubmission[]
  latestTurn?: AgentSessionLatestTurn | null
  /** Also true while the host may take no turn: Continue starts one. */
  isWorking: boolean
  /** Stable; a Continue click is the user's newer action, so it clears the composer's error. */
  reportComposerError: (text: null) => void
  /** The composer's send; false when the chat took nothing. */
  transport: NativeChatStructuredComposerTransport
  pending: readonly Pick<StructuredAgentSessionPendingSend, 'phase'>[]
}): NativeChatInterruptedContinuation {
  const t = useTranslate()
  const { target, sessionId, reportComposerError, transport } = input
  const hostLabel = useStructuredAgentSessionHostLabel(target)
  const wslDistro = useAppStoreKey('runtimeEnvironments', (runtimeEnvironments) =>
    wslHostDistroForTarget(target, runtimeEnvironments)
  )
  const capability = useStructuredAgentSessionHostCapabilityState(
    target,
    AGENT_SESSION_CONTINUE_INTERRUPTED_RUNTIME_CAPABILITY
  )
  // Suppress continuation during local launch resume; paired servers own their own chats.
  const launchPending = useNativeChatLaunchResumePending() && target.kind === 'local'
  const resuming = useNativeChatTargetRestartResuming(target).includes(sessionId) || launchPending
  // Both cuts read turn, status and request rows, so a streamed reply's text revision keeps them.
  const structureRows = rowsBesideStreamedText(input.journalItems)
  const { submissions, latestTurn } = input
  const cut = useMemo(
    () => latestNativeChatMurcottStopCut(structureRows, submissions, undefined, latestTurn),
    [structureRows, submissions, latestTurn]
  )
  // Past a usage limit the person writes the next message; no control sends one in their name.
  const usageLimitCut = useMemo(
    () => latestNativeChatUsageLimitCut(structureRows, submissions, undefined, latestTurn),
    [structureRows, submissions, latestTurn]
  )
  // Retains the dock card (with controls disabled) and its schedule/account metadata across
  // unconfirmed pending/held submissions until an accepted send or newer turn supersedes it.
  const unresolvedUsageLimitCut = useMemo(
    () =>
      latestUnresolvedNativeChatUsageLimitCut(structureRows, submissions, undefined, latestTurn),
    [structureRows, submissions, latestTurn]
  )
  // The transcript keeps this turn's usage-limit notice when the dock's card is not saying it.
  const currentTurnItemId = useMemo(
    () => latestNativeChatTurnItemIdSinceSend(structureRows, submissions, latestTurn),
    [structureRows, submissions, latestTurn]
  )
  const {
    auto: usageLimitAutoContinue,
    unavailable: usageLimitAutoContinueUnavailable,
    continueAt: usageLimitContinueAt,
    limitedAccount: usageLimitLimitedAccount,
    switchHold
  } = useNativeChatUsageLimitAutoContinue(target, sessionId, unresolvedUsageLimitCut)
  // Kept with the chat tab: a view released while Continue is being asked returns without offering it again.
  const [attempt, setAttempt] = useNativeChatViewGuard(
    'interrupted-continue',
    NO_NATIVE_CHAT_INTERRUPTED_CONTINUE_ATTEMPT
  )
  const {
    continueAvailable,
    offeredTurnItemId: offered,
    failed: failedHere
  } = nativeChatInterruptedContinueState({
    capability,
    cut,
    isWorking: input.isWorking,
    resuming,
    attempt
  })
  const usageLimitTurnItemId =
    usageLimitCut &&
    !input.isWorking &&
    !resuming &&
    !input.pending.some((entry) => entry.phase === 'sending') &&
    !transport.sendOut &&
    transport.sendBlockedReason === undefined
      ? usageLimitCut.turnItemId
      : null
  const continueNow = useCallback((): void => {
    if (offered === null) {
      return
    }
    const turnItemId = offered
    setAttempt({ asked: turnItemId, failedOn: null })
    reportComposerError(null)
    void nativeChatInterruptedContinueAccepted(
      callStructuredAgentSession<{ outcome?: string }>(target, 'agentSession.continueInterrupted', {
        sessionId,
        turnItemId
      })
    ).then((accepted) => {
      if (!accepted) {
        setAttempt((current) => failNativeChatInterruptedContinue(current, turnItemId))
      }
    })
  }, [offered, target, sessionId, reportComposerError, setAttempt])
  const takeAgain = useCallback(
    (itemId: string): Promise<boolean> =>
      callStructuredAgentSession<{ ok: boolean }>(target, 'agentSession.takeAgain', {
        sessionId,
        itemId
      }).then(
        (result) => result?.ok === true,
        () => false
      ),
    [target, sessionId]
  )
  const remoteHost = target.kind === 'environment'
  const view = useMemo(
    () => ({
      hostLabel,
      remoteHost,
      wslDistro,
      continueAvailable,
      offeredTurnItemId: offered,
      continueNow,
      // While another account may take the turn over, the turn line says so in place of the limit.
      usageLimitCut: input.isWorking || switchHold ? null : unresolvedUsageLimitCut,
      usageLimitTurnItemId: switchHold ? null : usageLimitTurnItemId,
      currentTurnItemId: input.isWorking || switchHold ? null : currentTurnItemId,
      usageLimitSwitchHold: switchHold ? unresolvedUsageLimitCut : null,
      usageLimitAutoContinue,
      usageLimitAutoContinueUnavailable,
      usageLimitContinueAt,
      usageLimitLimitedAccount,
      onUsageLimitHandOffStarted:
        usageLimitAutoContinue?.kind === 'scheduled' ? usageLimitAutoContinue.cancel : undefined,
      takeAgain
    }),
    [
      hostLabel,
      remoteHost,
      wslDistro,
      continueAvailable,
      offered,
      continueNow,
      input.isWorking,
      unresolvedUsageLimitCut,
      usageLimitTurnItemId,
      currentTurnItemId,
      switchHold,
      usageLimitAutoContinue,
      usageLimitAutoContinueUnavailable,
      usageLimitContinueAt,
      usageLimitLimitedAccount,
      takeAgain
    ]
  )
  const failedText = t(
    'components.native-chat.interruptedContinue.failed',
    "Couldn't continue this chat. Try again, or send a message."
  )
  return {
    view,
    continueError: failedHere
      ? {
          text: failedText,
          onDismiss: () => setAttempt((current) => ({ ...current, failedOn: null }))
        }
      : null
  }
}

export function NativeChatInterruptedContinueButton({
  onContinue
}: {
  onContinue: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const explanationId = useId()
  const explanation = t(
    'components.native-chat.interruptedContinue.explanation',
    'Continue, and the agent first checks whether its last step finished.'
  )
  return (
    <>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button type="button" size="xs" aria-describedby={explanationId} onClick={onContinue}>
            <Play />
            {t('components.native-chat.interruptedContinue.continue', 'Continue')}
          </Button>
        </TooltipTrigger>
        <TooltipContent side="top" sideOffset={4}>
          {explanation}
        </TooltipContent>
      </Tooltip>
      <span id={explanationId} className="sr-only">
        {explanation}
      </span>
    </>
  )
}
