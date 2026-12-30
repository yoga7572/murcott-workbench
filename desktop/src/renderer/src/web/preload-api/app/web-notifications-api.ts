import { buildNotificationOptions } from '../../../../../main/ipc/notifications/notification-options'
import type { PreloadApi } from '../../../../../preload/api-types'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import { reserveNotificationCooldown } from '../../../../../shared/notifications/notification-burst-cooldown'
import type {
  NotificationDispatchRequest,
  NotificationDispatchResult,
  NotificationSettings
} from '../../../../../shared/notifications/notification-settings-types'
import { isNotificationSourceEnabled } from '../../../../../shared/notifications/notification-source-gate'
import { parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import {
  windowBridge,
  type MurcottNotificationTarget,
  type MurcottWindowBridge
} from '../../window-bridge'
import { getStoredSettings } from '../preferences/web-preferences-store'
import { getBrowserPlatform } from '../web-storage'
import { usesCustomNotificationSound } from '../../../../../shared/notifications/notification-settings-types'

const sounds = import.meta.glob<string>('../../../../../../resources/notification-sounds/*.mp3', {
  eager: true,
  query: '?url',
  import: 'default'
})

/** Where a click leads; null when the news names no tab. */
export function notificationTarget(
  request: Pick<NotificationDispatchRequest, 'worktreeId' | 'paneKey' | 'surface'>
): MurcottNotificationTarget | null {
  const { worktreeId, paneKey } = request
  if (!worktreeId || !paneKey) {
    return null
  }
  const isChat = request.surface === 'agent-session' || chatPaneKeySessionId(paneKey) !== null
  return isChat || parsePaneKey(paneKey) ? { worktreeId, paneKey, isChat } : null
}

/** The original's main process decides this; the order of the refusals is the same as there. */
export function createWindowNotificationDispatch(deps: {
  bridge: Pick<MurcottWindowBridge, 'inFront' | 'notify' | 'guide'>
  readSettings: () => NotificationSettings
  now?: () => number
  onAnnounced?: (id: string, paneKey: string | undefined) => void
}): (request: NotificationDispatchRequest) => Promise<NotificationDispatchResult> {
  const recent = new Map<string, number>()
  const now = deps.now ?? Date.now
  return async (request) => {
    const settings = deps.readSettings()
    const muted =
      request.notificationSourceId !== undefined &&
      settings.mutedNotificationSourceIds.includes(request.notificationSourceId)
    if (muted || !isNotificationSourceEnabled(settings, request.source, request.agentState)) {
      const reason = !settings.enabled ? 'disabled' : muted ? 'host-muted' : 'source-disabled'
      return { delivered: false, reason }
    }
    if (settings.suppressWhenFocused && request.isActiveWorktree && (await deps.bridge.inFront())) {
      return { delivered: false, reason: 'suppressed-focus' }
    }
    const news = request.attentionKey ?? request.worktreeId ?? request.worktreeLabel ?? 'global'
    // Why more than the workspace, as the original has it: several seats share one here, and one that
    // waits for the person must not be dropped because another has just finished.
    const waits = request.agentState === 'waiting' || request.agentState === 'blocked'
    if (
      request.source !== 'test' &&
      !reserveNotificationCooldown(recent, JSON.stringify([news, request.paneKey, waits]), now())
    ) {
      return { delivered: false, reason: 'cooldown' }
    }
    const { title, body } = buildNotificationOptions(request)
    const result = await deps.bridge.notify({
      ...(request.notificationId ? { id: request.notificationId } : {}),
      title,
      body,
      silent:
        settings.customSoundId === 'none' ||
        (Boolean(deps.bridge.guide) && usesCustomNotificationSound(settings.customSoundId)),
      target: notificationTarget(request)
    })
    if (result.delivered && request.notificationId) {
      deps.onAnnounced?.(request.notificationId, request.paneKey)
    }
    return result
  }
}

type NotificationsApi = NonNullable<Partial<PreloadApi>['notifications']>

function createWindowNotificationsApi(bridge: MurcottWindowBridge): Partial<NotificationsApi> {
  let playing: HTMLAudioElement | null = null
  /** Announced and not yet read, by pane, so that reading a tab takes its banner away. */
  const announced = new Map<string, Set<string>>()
  const readPane = (paneKey: string | undefined): string[] => {
    const ids = paneKey ? announced.get(paneKey) : undefined
    announced.delete(paneKey ?? '')
    return ids ? [...ids] : []
  }
  return {
    dispatch: createWindowNotificationDispatch({
      bridge,
      readSettings: () => getStoredSettings().notifications,
      onAnnounced: (id, paneKey) => {
        if (paneKey) {
          announced.set(paneKey, (announced.get(paneKey) ?? new Set()).add(id))
        }
      }
    }),
    acknowledgeAttention: async (acknowledgement) => ({
      dismissed: await bridge.dismiss(acknowledgement.reads.flatMap((r) => readPane(r.paneKey)))
    }),
    dismiss: async (ids, paneKeys) => ({
      dismissed: await bridge.dismiss([...new Set([...ids, ...(paneKeys ?? []).flatMap(readPane)])])
    }),
    openSystemSettings: () => bridge.openNotificationSettings(),
    playSound: async (options) => {
      const settings = getStoredSettings().notifications
      const id = settings.customSoundId
      try {
        const url =
          id === 'custom'
            ? await bridge.guide?.customSound()
            : sounds[`../../../../../../resources/notification-sounds/${id}.mp3`]
        if (!url) {
          return { played: false, reason: 'missing-path' }
        }
        if (playing && !playing.ended && !playing.paused && !options?.force) {
          return { played: false, reason: 'deduped' }
        }
        playing?.pause()
        playing = new Audio(url)
        playing.volume = Math.max(
          0,
          Math.min(1, (options?.volume ?? settings.customSoundVolume ?? 100) / 100)
        )
        await playing.play()
        return { played: true }
      } catch {
        return { played: false, reason: 'playback-failed' }
      }
    },
    getPermissionStatus: async () => {
      const { supported, last } = await bridge.support()
      return { supported, platform: getBrowserPlatform(), requested: last !== null }
    },
    // Why never authoritative: macOS tells an unsigned program only what became of the last one sent.
    probeDelivery: async () => {
      const { supported, last } = await bridge.support()
      return {
        state: !supported ? 'unsupported' : (last ?? 'awaiting-decision'),
        authoritative: false
      }
    }
  }
}

export function createNotificationsApi(): NotificationsApi {
  const bridge = windowBridge()
  return {
    getDesktopAwayState: async () => undefined,
    dispatch: () => Promise.resolve({ delivered: false, reason: 'not-supported' }),
    acknowledgeAttention: () => Promise.resolve({ dismissed: 0 }),
    dismiss: () => Promise.resolve({ dismissed: 0 }),
    // The browser client relays nothing to phones, so there is nothing to settle.
    settleStructuredPrompts: () => Promise.resolve(),
    structuredChatClosed: () => Promise.resolve(),
    openSystemSettings: () => Promise.resolve(),
    getPermissionStatus: () =>
      Promise.resolve({ supported: false, platform: getBrowserPlatform(), requested: false }),
    probeDelivery: () => Promise.resolve({ state: 'unsupported' as const, authoritative: false }),
    playSound: () => Promise.resolve({ played: false, reason: 'missing-path' }),
    // The browser client's host never shows a native banner, so nothing asks it to play a sound.
    onPlayRequested: () => () => {},
    ...(bridge ? createWindowNotificationsApi(bridge) : {})
  }
}
