import type { PreloadApi } from '../../../../../preload/api-types'
import {
  ONBOARDING_FLOW_VERSION,
  getDefaultOnboardingState
} from '../../../../../shared/onboarding/onboarding-defaults'
import type { OnboardingState } from '../../../../../shared/onboarding/onboarding-state-types'
import { ONBOARDING_STORAGE_KEY, readJson, writeJson } from '../web-storage'
import { windowBridge } from '../../window-bridge'
import { flushHostCopy } from '../preferences/host-copy'

export function getStoredOnboarding(): OnboardingState {
  const storedRaw = window.localStorage.getItem(ONBOARDING_STORAGE_KEY)
  const guide = windowBridge()?.guide
  if (guide) {
    const fresh = getDefaultOnboardingState()
    const stored = readJson(ONBOARDING_STORAGE_KEY, fresh)
    // Earlier local windows wrote a synthetic dismissal. Keep closed profiles quiet until manual replay.
    if (stored.closedAt !== null || stored.windowPage) {
      return { ...stored, checklist: { ...fresh.checklist, ...stored.checklist } }
    }
    return guide.automatic ? { ...fresh, windowPage: 'welcome' } : closeWebOnboarding(fresh)
  }
  if (storedRaw) {
    const stored = readJson(ONBOARDING_STORAGE_KEY, getDefaultOnboardingState())
    if (stored.checklist.dismissed) {
      return stored
    }
    const closed = closeWebOnboarding(stored)
    writeJson(ONBOARDING_STORAGE_KEY, closed)
    return closed
  }
  const closed = closeWebOnboarding(getDefaultOnboardingState())
  // Why: paired clients already have an Murcott server; skip desktop first-run onboarding that would probe browser-local tools.
  writeJson(ONBOARDING_STORAGE_KEY, closed)
  return closed
}

export function closeWebOnboarding(base: OnboardingState): OnboardingState {
  return {
    ...base,
    flowVersion: ONBOARDING_FLOW_VERSION,
    closedAt: Date.now(),
    outcome: 'dismissed',
    checklist: {
      ...base.checklist,
      dismissed: true
    }
  }
}

export function createWebOnboardingApi(): Partial<PreloadApi> {
  return {
    onboarding: {
      get: () => Promise.resolve(getStoredOnboarding()),
      update: async (updates) => {
        const current = getStoredOnboarding()
        const next: OnboardingState = {
          ...current,
          ...updates,
          flowVersion: ONBOARDING_FLOW_VERSION,
          checklist: {
            ...current.checklist,
            ...updates.checklist
          }
        }
        writeJson(ONBOARDING_STORAGE_KEY, next)
        if (windowBridge()?.guide) {
          await flushHostCopy()
          if (updates.closedAt != null) {
            window.dispatchEvent(new Event('murcott:guide-closed'))
          }
        }
        return next
      },
      // Why: the browser client has no profile from before Chat UI left Experimental.
      getChatUiLaunchTipVariant: () => Promise.resolve('none')
    }
  }
}
