import { agentSessionFailureDetailText } from '../../../../../../../shared/agent-session/failures/agent-session-failure-quoted-detail'
import {
  readWholeAgentSessionFailureFact,
  type AgentSessionFailureFact
} from '../../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureStatedByRow } from '../../../../../../../shared/agent-session/failures/agent-session-visible-failures'
import { classifyDispatchRejection } from '../../../../../../../shared/agent-session/requests/structured-agent-session-dispatch-rejection'
import { agentJournalSubmissionKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionRejectionParts } from '../../../../../../../shared/agent-session/failures/structured-agent-session-rejection-words'
import { structuredAgentSessionRejectedShownInPlace } from '../../../../../../../shared/agent-session/view/structured-agent-session-message-projection'
import { agentSessionWriteNotDoneParts } from '../../../../../../../shared/agent-session/failures/agent-session-refusal-notice'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import { sentAgainMessageId } from '../../../../../../../shared/agent-session/requests/agent-session-sent-again'
import { translate } from '@/i18n/i18n'
import { agentSessionWriteNoticeText } from '../../../messages/notices/agent-session-write-notice-text'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import { nativeChatUploadDeliveryNoticeView } from '../../../attachments/uploads/native-chat-upload-refusal-copy'
import {
  dismissStructuredAgentSessionPendingSend,
  retryStructuredAgentSessionPendingSend
} from './structured-agent-session-message-sender'
import type {
  StructuredAgentSessionPendingSend,
  StructuredAgentSessionUploadFailureReason
} from './structured-agent-session-pending-sends'

/** One shared value, so a rebuilt map re-renders no row still sending. */
const STRUCTURED_AGENT_SESSION_DELIVERY_SENDING: NativeChatDeliveryNotice = { sending: true }
const NO_COMMANDS: ReadonlySet<string> = new Set()

/** Uploading or upload-failed delivery notice shared by structured chats and remote bot groups. */
export function nativeChatUploadDeliveryNotice(args: {
  uploadState: 'uploading' | 'failed' | undefined
  stalled?: boolean
  uploadFailureReason?: StructuredAgentSessionUploadFailureReason
  targetAgent?: AgentType
  onRetry: () => void
  onDismiss: () => void
}): NativeChatDeliveryNotice | undefined {
  if (args.uploadState === 'uploading') {
    return {
      sending: true,
      ...(args.targetAgent ? { targetAgent: args.targetAgent } : {}),
      waiting: true,
      text: translate(
        'components.native-chat.composer.waitingForUpload',
        'Waiting for upload to finish…'
      ),
      onDismiss: args.onDismiss
    }
  }
  if (args.uploadState === 'failed') {
    const reason = args.uploadFailureReason ?? (args.stalled ? 'stalled' : undefined)
    const view =
      reason !== undefined
        ? nativeChatUploadDeliveryNoticeView(reason)
        : { text: translate('components.native-chat.composer.uploadFailed', 'Upload failed') }
    return {
      sending: true,
      ...(args.targetAgent ? { targetAgent: args.targetAgent } : {}),
      ...view,
      onRetry: args.onRetry,
      onDismiss: args.onDismiss
    }
  }
  return undefined
}

/** The same words went out once more, or wait to, after this one was given up on. */
function sentAgainSince(
  submission: AgentJournalSubmission,
  submissions: readonly AgentJournalSubmission[],
  pending: readonly StructuredAgentSessionPendingSend[]
): boolean {
  const next = sentAgainMessageId(submission.clientMessageId, submission.sentAgain)
  if (next === null || pending.some((entry) => entry.clientMessageId === next)) {
    return true
  }
  return submissions.some(
    (other) =>
      other.clientMessageId !== submission.clientMessageId &&
      other.payloadFingerprint === submission.payloadFingerprint &&
      other.submittedAt >= (submission.resolvedAt ?? Infinity)
  )
}

/** Show sending until host rows arrive and host-worded rejections afterward; settled uncertain input remains ordinary transcript content. */
export function structuredAgentSessionDeliveryNotices(args: {
  pending: readonly StructuredAgentSessionPendingSend[]
  submissions: readonly AgentJournalSubmission[]
  agentName: string
  startFailures: readonly AgentSessionFailureFact[]
  commandItemIds?: ReadonlySet<string>
  /** The host types into the CLI's terminal, where typed is not yet received: each step is said, and
   *  sending again is the person's to press. */
  sendAgain?: (clientMessageId: string) => void
}): ReadonlyMap<string, NativeChatDeliveryNotice> {
  const { agentName, sendAgain, submissions } = args
  const notices = new Map<string, NativeChatDeliveryNotice>()
  // A row under the id is the host's to describe, before the sender settles from it.
  const recorded = new Set(submissions.map((submission) => submission.clientMessageId))
  for (const entry of args.pending) {
    if (entry.phase !== 'unconfirmed' && !recorded.has(entry.clientMessageId)) {
      const id = agentJournalSubmissionKey(entry.clientMessageId)
      const targetAgent = entry.targetSelection?.agent
      const uploadNotice = nativeChatUploadDeliveryNotice({
        uploadState: entry.uploadState,
        stalled: entry.uploadFailureReason === 'stalled',
        uploadFailureReason: entry.uploadFailureReason,
        ...(targetAgent ? { targetAgent } : {}),
        onRetry: () => retryStructuredAgentSessionPendingSend(entry.clientMessageId),
        onDismiss: () => dismissStructuredAgentSessionPendingSend(entry.clientMessageId)
      })
      if (uploadNotice) {
        notices.set(id, uploadNotice)
      } else {
        notices.set(
          id,
          targetAgent ? { sending: true, targetAgent } : STRUCTURED_AGENT_SESSION_DELIVERY_SENDING
        )
      }
    }
  }
  const shown = submissions.some((submission) => submission.dispatchState === 'rejected')
    ? structuredAgentSessionRejectedShownInPlace(submissions, args.commandItemIds ?? NO_COMMANDS)
        .shown
    : new Set<string>()
  for (const submission of submissions) {
    const id = agentJournalSubmissionKey(submission.clientMessageId)
    if (submission.dispatchState === 'pending') {
      const targetAgent = submission.targetSelection?.agent
      if (sendAgain && submission.handedOverAt !== undefined) {
        notices.set(id, {
          sending: true,
          waiting: true,
          text: translate(
            'components.native-chat.delivery.typedWaiting',
            'In the terminal. Waiting for the CLI to confirm it.'
          )
        })
        continue
      }
      notices.set(
        id,
        targetAgent ? { sending: true, targetAgent } : STRUCTURED_AGENT_SESSION_DELIVERY_SENDING
      )
    } else if (
      submission.dispatchState === 'unknown' &&
      submission.reason === 'delivery_interrupted'
    ) {
      // The text may still be editable in the terminal. Never offer a blind replay.
      notices.set(id, {
        text: translate(
          'components.native-chat.delivery.submitWithheld',
          'Enter was withheld. Check the terminal for a draft before continuing.'
        )
      })
    } else if (submission.dispatchState === 'unknown' && sendAgain) {
      notices.set(
        id,
        sentAgainSince(submission, submissions, args.pending)
          ? {
              text: translate(
                'components.native-chat.delivery.unconfirmedSentAgain',
                'Not clear whether this arrived. You had it sent again.'
              )
            }
          : {
              text: translate(
                'components.native-chat.delivery.typedUnconfirmed',
                'Not clear whether this arrived. Check the terminal tab before you send it again.'
              ),
              onSendAgain: () => sendAgain(submission.clientMessageId)
            }
      )
    } else if (
      submission.dispatchState === 'rejected' &&
      shown.has(id) &&
      sendAgain &&
      sentAgainSince(submission, submissions, args.pending)
    ) {
      notices.set(id, {
        text: translate(
          'components.native-chat.delivery.notSentSentAgain',
          'This was not sent. You had it sent again.'
        )
      })
    } else if (submission.dispatchState === 'rejected' && shown.has(id)) {
      // A failed start's words, unless its row carries them; other sentences quote their own.
      const fact = readWholeAgentSessionFailureFact(submission.rejection)
      const statedByRow = agentSessionFailureStatedByRow(fact, args.startFailures)
      const detail =
        fact &&
        classifyDispatchRejection({ reason: null, rejection: fact }).category === 'startFailed' &&
        !statedByRow
          ? agentSessionFailureDetailText(fact)
          : undefined
      notices.set(id, {
        failureKind: statedByRow ? undefined : fact?.kind,
        ...(fact?.kind === 'notSignedIn' && !statedByRow
          ? { signIn: { agentName, ...(fact.account ? { account: fact.account } : {}) } }
          : {}),
        text: agentSessionWriteNoticeText(
          statedByRow
            ? agentSessionWriteNotDoneParts('send')
            : structuredAgentSessionRejectionParts(submission.reason, 'send', fact, { agentName })
        ),
        ...(detail ? { detail } : {}),
        ...(sendAgain ? { onSendAgain: () => sendAgain(submission.clientMessageId) } : {})
      })
    }
  }
  return notices
}
