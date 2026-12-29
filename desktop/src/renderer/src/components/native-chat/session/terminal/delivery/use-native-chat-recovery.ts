import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { useTranslate } from '@/i18n/use-translate'
import type { NativeChatDeliveryNotice } from '../../../messages/rows/NativeChatMessageRow'
import { subscribeToNativeChatComposerDraft } from '../../../drafts/native-chat-composer-draft-store'
import {
  canEditNativeChatRecovery,
  discardNativeChatRecovery,
  editNativeChatRecovery,
  readNativeChatRecoveries,
  subscribeToNativeChatRecoveries,
  trackNativeChatRecovery,
  type NativeChatRecoveredDelivery,
  type NativeChatRecoveryScope
} from '../../../drafts/native-chat-pty-recovery'
import type { NativeChatOptimisticSendOutcome } from './native-chat-optimistic-send-outcome'

const EMPTY: NativeChatRecoveredDelivery[] = []

export function useNativeChatRecovery(
  scope: NativeChatRecoveryScope | null,
  cancel: (id: string, discard: boolean) => void
) {
  const t = useTranslate()
  const current = useRef(scope)
  useLayoutEffect(() => {
    current.current = scope
    return () => {
      current.current = null
    }
  }, [scope])
  const [saved, setSaved] = useState<{
    scope: NativeChatRecoveryScope
    rows: NativeChatRecoveredDelivery[]
  }>()
  const rows = scope && saved?.scope === scope ? saved.rows : EMPTY
  const refresh = useCallback(() => {
    if (!scope) {
      return
    }
    void readNativeChatRecoveries(scope)
      .then((entries) => {
        if (scope === current.current) {
          setSaved({ scope, rows: entries.length ? entries : EMPTY })
        }
      })
      .catch(() => {})
  }, [scope])

  useEffect(() => {
    if (!scope) {
      return
    }
    refresh()
    return subscribeToNativeChatRecoveries((changed) => {
      if (changed.ptyId === scope.ptyId) {
        refresh()
      }
    })
  }, [scope, refresh])

  const subscribe = useCallback(
    (listener: () => void) =>
      scope && rows.length ? subscribeToNativeChatComposerDraft(scope.paneKey, listener) : () => {},
    [scope, rows]
  )
  const canEdit = useSyncExternalStore(
    subscribe,
    () => !!scope && canEditNativeChatRecovery(scope.paneKey)
  )
  const notices = useMemo(() => {
    const result = new Map<string, NativeChatDeliveryNotice>()
    if (!scope) {
      return result
    }
    for (const row of rows) {
      const done = () => {
        cancel(row.id, true)
        refresh()
      }
      const rejected = row.delivery === 'rejected'
      result.set(`pending:${row.id}`, {
        text: rejected
          ? t('components.native-chat.messageNotSent', 'Message not sent')
          : t(
              'components.native-chat.deliveryUnknown',
              'Delivery unconfirmed. Check the terminal before sending again.'
            ),
        ...(rejected && canEdit
          ? {
              onEdit: () => {
                void editNativeChatRecovery(scope, row.id, () => current.current === scope)
                  .then((edited) => {
                    if (edited) {
                      done()
                    }
                  })
                  .catch(() => {})
              }
            }
          : {}),
        onDismiss: () => {
          void discardNativeChatRecovery(scope, row.id)
            .then(done)
            .catch(() => {})
        }
      })
    }
    return result
  }, [rows, scope, canEdit, cancel, refresh, t])

  const retain: NativeChatOptimisticSendOutcome['retain'] = (id, paneKey, ptyId, text, outcome) => {
    if (scope && scope.paneKey === paneKey && scope.ptyId === ptyId) {
      void trackNativeChatRecovery(scope, id, text, outcome).catch(() => {})
    }
  }
  return { rows, notices, retain }
}
