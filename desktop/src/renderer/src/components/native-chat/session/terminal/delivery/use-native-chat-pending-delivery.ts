import type { NativeChatComposerHandle } from '../../../composer/native-chat-composer-types'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { returnMessageToComposer } from '../../structured/delivery/structured-agent-session-message-hand-back'
import { useTranslate } from '@/i18n/use-translate'
import { useUiLanguageRevision } from '@/i18n/use-ui-language-revision'
import type { AgentType } from '../../../../../../../shared/agent-status/contracts/agent-status-types'
import { createNonSecureContextUuid } from '../../../../../../../shared/identifiers/non-secure-context-uuid'
import type { NativeChatMessage } from '../../../../../../../shared/native-chat/native-chat-types'
import {
  pendingSendsAsMessages,
  prunePendingSends,
  releaseEmptyTranscriptClaims,
  type NativeChatPendingSend
} from '../../../../../../../shared/native-chat/transcript/pending-sends/native-chat-pending-sends'
import {
  appendPendingSendCache,
  nextNativeChatPendingSendId,
  readPendingSendCache,
  writePendingSendCache
} from './native-chat-pending'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import type { ReadState } from '../read/native-chat-live-session-contract'
import { nativeChatRecoveryScope } from '../../../drafts/native-chat-pty-recovery'
import { useNativeChatRecovery } from './use-native-chat-recovery'

/** Wait for transcript evidence after lost write acknowledgment; mobile uses the same hold. */
export const NATIVE_CHAT_UNCONFIRMED_SEND_HOLD_MS = 20_000

/** One shared value, so a rebuilt map re-renders no row still sending. */
const PENDING_DELIVERY_SENDING: NativeChatDeliveryNotice = { sending: true }
const NO_NOTICES: ReadonlyMap<string, NativeChatDeliveryNotice> = new Map()

/** Keep optimistic PTY echoes and definite transport outcomes until reconciliation. */
export function useNativeChatPendingDelivery(args: {
  workspaceId?: string
  ptyId?: string | null
  paneKey: string
  agent: AgentType
  composerRef?: { current: NativeChatComposerHandle | null }
  workingEpoch?: number | null
  /** `readPhase` 'ready' with a `sessionId` means an empty `messages` was a real read. */
  session: {
    messages: NativeChatMessage[]
    readPhase?: ReadState['phase']
    sessionId?: string | null
  }
}) {
  const t = useTranslate()
  const languageRevision = useUiLanguageRevision()
  const { paneKey, agent, composerRef, workingEpoch } = args
  const { messages } = args.session
  const sessionId = args.session.sessionId ?? null
  // Without a sessionId, ready is an unread placeholder.
  const readEmptySessionId =
    args.session.readPhase === 'ready' && messages.length === 0 ? sessionId : null
  const recoveryScope = useMemo(
    () => nativeChatRecoveryScope(agent, paneKey, args.workspaceId, sessionId, args.ptyId),
    [agent, paneKey, args.workspaceId, sessionId, args.ptyId]
  )
  const scope = useMemo(
    () => ({
      paneKey,
      agent,
      conversation: recoveryScope ? JSON.stringify(recoveryScope) : undefined
    }),
    [paneKey, agent, recoveryScope]
  )
  const [cache, setCache] = useState(() => ({ scope, entries: readPendingSendCache(scope) }))
  if (cache.scope !== scope) {
    setCache({ scope, entries: readPendingSendCache(scope) })
  }
  // A late receipt still updates its own cache, never the next terminal's visible rows.
  const setPending = useCallback(
    (entries: NativeChatPendingSend[]) => {
      setCache((current) => (current.scope === scope ? { scope, entries } : current))
    },
    [scope]
  )
  const live = useMemo(
    () => releaseEmptyTranscriptClaims(cache.entries, sessionId),
    [cache.entries, sessionId]
  )
  const save = useCallback(
    (update: (entries: NativeChatPendingSend[]) => NativeChatPendingSend[]) => {
      const current = readPendingSendCache(scope)
      const next = update(current)
      // Stream pruning runs frequently; no-op updates must not rerender the list.
      if (next !== current) {
        setPending(writePendingSendCache(scope, next))
      }
    },
    [scope, setPending]
  )
  useEffect(() => {
    save((entries) => prunePendingSends(releaseEmptyTranscriptClaims(entries, sessionId), messages))
  }, [messages, save, sessionId])
  const record = useCallback(
    (text: string, imagePaths?: string[], recovery = false) => {
      const sentAt = Date.now()
      const boundary = messages.at(-1)
      const entry: NativeChatPendingSend = {
        id: recoveryScope ? createNonSecureContextUuid() : nextNativeChatPendingSendId(sentAt),
        text,
        ...(recovery ? { recovery: true } : {}),
        sentAt,
        ...(workingEpoch !== undefined ? { queuedDuringWorkingEpoch: workingEpoch } : {}),
        afterMessageId: boundary?.id ?? null,
        afterMessageTimestamp: boundary?.timestamp ?? null,
        ...(readEmptySessionId ? { afterEmptyTranscriptSessionId: readEmptySessionId } : {}),
        ...(imagePaths ? { imagePaths } : {})
      }
      setPending(appendPendingSendCache(scope, entry))
      return entry.id
    },
    [messages, readEmptySessionId, scope, workingEpoch, recoveryScope, setPending]
  )
  const cancel = useCallback(
    (id: string, discard = false) =>
      save((entries) => entries.filter((entry) => entry.id !== id || (entry.recovery && !discard))),
    [save]
  )
  const recovery = useNativeChatRecovery(recoveryScope, cancel)
  const pending = useMemo(
    () =>
      recovery.rows.length
        ? live.filter((entry) => !recovery.notices.has(`pending:${entry.id}`))
        : live,
    [live, recovery.rows, recovery.notices]
  )
  const reject = useCallback(
    (id: string) =>
      save((entries) =>
        entries.map((entry) => (entry.id === id ? { ...entry, delivery: 'rejected' } : entry))
      ),
    [save]
  )
  const holdUnconfirmed = useCallback(
    (id: string) =>
      save((entries) =>
        entries.map((entry) =>
          entry.id === id &&
          (!entry.delivery || entry.recovery) &&
          entry.writeUnconfirmedAt === undefined
            ? { ...entry, delivery: undefined, writeUnconfirmedAt: Date.now() }
            : entry
        )
      ),
    [save]
  )
  // Stop cannot discard failed or uncertain writes: their bubbles may hold the only message copy.
  const clear = useCallback(
    () =>
      save((entries) =>
        entries.filter(
          (entry) => entry.delivery || entry.recovery || entry.writeUnconfirmedAt !== undefined
        )
      ),
    [save]
  )

  // Only lost acknowledgments trigger uncertainty; acknowledged/queued sends wait for their transcript row.
  const nextHoldDeadline = useMemo(() => {
    const deadlines = pending.flatMap((entry) =>
      entry.writeUnconfirmedAt !== undefined && !entry.delivery
        ? [entry.writeUnconfirmedAt + NATIVE_CHAT_UNCONFIRMED_SEND_HOLD_MS]
        : []
    )
    return deadlines.length > 0 ? Math.min(...deadlines) : null
  }, [pending])
  useEffect(() => {
    if (nextHoldDeadline === null) {
      return
    }
    const timer = setTimeout(
      () => {
        const now = Date.now()
        save((entries) => {
          const due = entries.filter(
            (entry) =>
              entry.writeUnconfirmedAt !== undefined &&
              !entry.delivery &&
              entry.writeUnconfirmedAt + NATIVE_CHAT_UNCONFIRMED_SEND_HOLD_MS <= now
          )
          if (due.length === 0) {
            return entries
          }
          const unmatched = new Set(
            pendingSendsAsMessages(releaseEmptyTranscriptClaims(due, sessionId), messages).map(
              (message) => message.id
            )
          )
          if (unmatched.size === 0) {
            return entries
          }
          return entries.map((entry) =>
            due.includes(entry) && unmatched.has(`pending:${entry.id}`)
              ? { ...entry, delivery: 'unconfirmed' as const }
              : entry
          )
        })
      },
      Math.max(0, nextHoldDeadline - Date.now())
    )
    return () => clearTimeout(timer)
  }, [nextHoldDeadline, messages, save, sessionId])

  const notices = useMemo(() => {
    if (!recovery.notices.size && !pending.some((entry) => entry.delivery !== 'unconfirmed')) {
      return NO_NOTICES
    }
    const result = new Map(recovery.notices)
    for (const entry of pending) {
      // In flight: the transcript works the chat from Send, as for structured chats.
      if (
        entry.delivery === undefined &&
        !entry.recovery &&
        entry.writeUnconfirmedAt === undefined
      ) {
        result.set(`pending:${entry.id}`, PENDING_DELIVERY_SENDING)
      }
      if (entry.delivery !== 'rejected') {
        continue
      }
      result.set(`pending:${entry.id}`, {
        text: t('components.native-chat.messageNotSent', 'Message not sent'),
        ...(composerRef
          ? {
              onSend: () => {
                if (composerRef.current?.resend?.(entry.text, entry.imagePaths)) {
                  cancel(entry.id, true)
                }
              }
            }
          : {}),
        onEdit: () => {
          if (
            returnMessageToComposer(paneKey, `pending-${entry.id}`, [
              { type: 'text', text: entry.text },
              ...(entry.imagePaths ?? []).map((path) => ({ type: 'image-ref' as const, path }))
            ])
          ) {
            cancel(entry.id, true)
          }
        },
        onDismiss: () => cancel(entry.id, true)
      })
    }
    return result
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- translate() reads the UI language implicitly.
  }, [pending, cancel, paneKey, composerRef, languageRevision, t, recovery.notices])
  return {
    pending,
    recovered: recovery.rows,
    retain: recovery.retain,
    record,
    cancel,
    reject,
    holdUnconfirmed,
    clear,
    notices
  }
}

export function useNativeChatOptimisticSend(
  record: ReturnType<typeof useNativeChatPendingDelivery>['record'],
  setWorkingInterrupted: (value: boolean) => void
) {
  return useCallback(
    (...input: Parameters<typeof record>) => {
      setWorkingInterrupted(false)
      return record(...input)
    },
    [record, setWorkingInterrupted]
  )
}
