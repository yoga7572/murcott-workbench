import type { OnboardingState } from '../../../../shared/onboarding/onboarding-state-types'
import { windowBridge } from '@/web/window-bridge'

const ONBOARDING_REOPENED_EVENT = 'murcott:onboarding-reopened'

export async function showOnboardingFromRenderer(
  mode: 'restart' | 'resume' = 'restart'
): Promise<void> {
  const current = await window.api.onboarding.get()
  const nextOnboarding = await window.api.onboarding.update({
    closedAt: null,
    outcome: null,
    lastCompletedStep: mode === 'resume' ? current.lastCompletedStep : -1,
    ...(windowBridge()?.guide
      ? {
          windowPage: mode === 'resume' && current.windowPage ? current.windowPage : 'welcome',
          surfaceChosen: current.surfaceChosen ?? current.closedAt !== null
        }
      : {}),
    // Manual reopening clears dismissal while preserving activation history.
    checklist: { dismissed: false }
  })
  window.dispatchEvent(
    new CustomEvent<OnboardingState>(ONBOARDING_REOPENED_EVENT, { detail: nextOnboarding })
  )
}

export function onOnboardingReopened(callback: (state: OnboardingState) => void): () => void {
  const listener = (event: Event): void => {
    callback((event as CustomEvent<OnboardingState>).detail)
  }
  window.addEventListener(ONBOARDING_REOPENED_EVENT, listener)
  return () => window.removeEventListener(ONBOARDING_REOPENED_EVENT, listener)
}
