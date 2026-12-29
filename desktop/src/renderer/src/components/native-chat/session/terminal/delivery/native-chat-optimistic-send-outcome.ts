import type { NativeChatPtySubmissionOutcome } from '../send/native-chat-pty-send-queue'

export type NativeChatOptimisticSendOutcome = {
  retain?: (
    id: string,
    paneKey: string,
    ptyId: string,
    text: string,
    outcome: Promise<NativeChatPtySubmissionOutcome>
  ) => void
  /** The host refused the write: mark the echo "Message not sent". */
  reject: (pendingId: string) => void
  /** The write acknowledgment was lost: hold the echo, then flag it unconfirmed. */
  holdUnconfirmed: (pendingId: string) => void
}
