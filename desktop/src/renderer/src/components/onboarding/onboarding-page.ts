import type { OnboardingState } from '../../../../shared/onboarding/onboarding-state-types'
import { windowBridge } from '@/web/window-bridge'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import { type OnboardingStepSkipOptions, resolveStepIndex } from './onboarding-flow-state'
import { STEPS, stepIndexAfterCompletedStep } from './use-onboarding-flow-types'

export function resumePage(
  onboarding: OnboardingState,
  lastCompleted: number,
  skip: OnboardingStepSkipOptions
) {
  const page = STEPS.findIndex((step) => step.id === onboarding.windowPage)
  const start = page === -1 ? stepIndexAfterCompletedStep(lastCompleted) : page
  return resolveStepIndex(start, skip, 'forward')
}

export async function jumpPage(
  index: number,
  current: number,
  skip: OnboardingStepSkipOptions,
  setPage: (step: number) => void,
  onChange: (state: OnboardingState) => void,
  setError: (error: string | null) => void
) {
  const target = resolveStepIndex(index, skip, index < current ? 'backward' : 'forward')
  setError(null)
  try {
    if (windowBridge()?.guide) {
      onChange(
        await window.api.onboarding.update({
          windowPage: index < 0 ? 'permissions' : STEPS[target].id
        })
      )
    }
    setPage(target)
  } catch (error) {
    setError(readIpcErrorDetail(error) ?? String(error))
  }
}
