import { create } from 'zustand'
import {
  detectUiLanguage,
  getBrowserLanguageDetection,
  setRendererLanguageDetection,
  type UiLanguageDetection
} from '../../../shared/i18n/ui-locale'
import { windowBridge } from '../web/window-bridge'
import { isWebClientLocation } from '../app-shell/platform/web-client-location'
import { withTimeout } from '../../../shared/concurrency/promise-timeout-fallback'

export const useLanguageReadiness = create<{
  ready: boolean
  error: boolean
  loading: boolean
  detection: UiLanguageDetection | null
  retryCount: number
  retryLanguageLoad: () => void
}>()((set) => ({
  ready: false,
  error: false,
  loading: false,
  detection: null,
  retryCount: 0,
  retryLanguageLoad: () =>
    set((state) => (state.loading ? state : { loading: true, retryCount: state.retryCount + 1 }))
}))

let detectionPromise: Promise<UiLanguageDetection> | undefined

function publishLanguageDetection(detection: UiLanguageDetection): UiLanguageDetection {
  setRendererLanguageDetection(detection)
  useLanguageReadiness.setState({ detection })
  return detection
}

export function initializeLanguageDetection(): Promise<UiLanguageDetection> {
  const currentDetection = useLanguageReadiness.getState().detection
  if (currentDetection) {
    return Promise.resolve(currentDetection)
  }
  detectionPromise ??= (async () => {
    // The shell window knows what macOS is set to; its page is only told what Chromium has a file for.
    const languages = windowBridge()?.languages
    if (languages?.length) {
      return publishLanguageDetection(detectUiLanguage(languages, 'native'))
    }
    let detection: UiLanguageDetection | null = null
    const browserClient = isWebClientLocation()
    const browserDetection = getBrowserLanguageDetection(
      browserClient ? 'browser' : 'browser-fallback'
    )
    if (!browserClient) {
      try {
        const snapshot = window.api?.app?.getSystemLanguageDetection?.(
          browserDetection.detectedTag ? [browserDetection.detectedTag] : []
        )
        if (snapshot) {
          detection = await withTimeout<UiLanguageDetection | null>(
            snapshot.then((nativeDetection) =>
              nativeDetection ? publishLanguageDetection(nativeDetection) : null
            ),
            1000,
            null
          )
        }
      } catch {
        // Older local bridges do not provide the optional snapshot.
      }
    }
    detection ??= useLanguageReadiness.getState().detection ?? browserDetection
    return publishLanguageDetection(detection)
  })()
  return detectionPromise
}
