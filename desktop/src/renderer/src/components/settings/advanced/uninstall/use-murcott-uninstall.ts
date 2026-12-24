import { useCallback, useEffect, useRef, useState } from 'react'
import { toast } from 'sonner'
import {
  MURCOTT_UNINSTALL_STEPS,
  type MurcottUninstallFinishAction,
  type MurcottUninstallPlan,
  type MurcottUninstallRunStepArgs,
  type MurcottUninstallStep
} from '../../../../../../shared/uninstall/murcott-uninstall-types'
import {
  getMurcottUninstallStepStates,
  markMurcottUninstallStepFailed
} from '../../../../../../shared/uninstall/murcott-uninstall-steps'
import { useMountedRef } from '@/hooks/useMountedRef'
import { translate } from '@/i18n/i18n'
import { mergeMurcottUninstallStepResult } from './murcott-uninstall-plan-state'

export type MurcottUninstallPhase = 'idle' | 'reconfirm' | 'running' | 'done'

function reviewPhase(plan: MurcottUninstallPlan): MurcottUninstallPhase {
  const hasResults = MURCOTT_UNINSTALL_STEPS.some((step) =>
    getMurcottUninstallStepStates(plan, step).some(
      (state) => state === 'removed' || state === 'error' || state === 'kept-shared'
    )
  )
  return hasResults ? 'reconfirm' : 'idle'
}

export type MurcottUninstallModel = {
  plan: MurcottUninstallPlan | null
  loadFailed: boolean
  phase: MurcottUninstallPhase
  runningStep: MurcottUninstallStep | null
  /** `step` or `step:id` keys with a retry in flight. */
  retrying: ReadonlySet<string>
  start: () => void
  retry: (args: MurcottUninstallRunStepArgs) => void
  reload: () => void
  finish: (action: MurcottUninstallFinishAction) => void
}

export function murcottUninstallRetryKey(step: MurcottUninstallStep, id?: string): string {
  return id ? `${step}:${id}` : step
}

const failureDetail = (): string =>
  translate('settings.uninstall.stepFailed', 'Murcott could not finish this step.')

/** Main owns cleanup through Settings unmounts. This view observes progress and submits retries. */
export function useMurcottUninstall(): MurcottUninstallModel {
  const mountedRef = useMountedRef()
  const [plan, setPlan] = useState<MurcottUninstallPlan | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [phase, setPhase] = useState<MurcottUninstallPhase>('idle')
  const [runningStep, setRunningStep] = useState<MurcottUninstallStep | null>(null)
  const [retrying, setRetrying] = useState<ReadonlySet<string>>(() => new Set())
  const loadGeneration = useRef(0)
  const planRef = useRef<MurcottUninstallPlan | null>(null)

  const applyPlan = useCallback((next: MurcottUninstallPlan): void => {
    planRef.current = next
    setPlan(next)
  }, [])

  const review = useCallback(
    (next: MurcottUninstallPlan) => {
      applyPlan(next)
      setRunningStep(null)
      setRetrying(new Set())
      setPhase(reviewPhase(next))
      toast.info(
        translate(
          'settings.uninstall.planChanged',
          'The uninstall plan changed. Review it and confirm again.'
        )
      )
    },
    [applyPlan]
  )

  const reload = useCallback((): void => {
    const generation = ++loadGeneration.current
    setLoadFailed(false)
    window.api.murcottUninstall.getPlan().then(
      (next) => {
        if (mountedRef.current && generation === loadGeneration.current) {
          applyPlan(next)
          setPhase(next.completed ? 'done' : reviewPhase(next))
        }
      },
      (error) => {
        console.error('[uninstall] failed to read the uninstall plan:', error)
        if (mountedRef.current && generation === loadGeneration.current) {
          setLoadFailed(true)
        }
      }
    )
  }, [applyPlan, mountedRef])

  useEffect(() => {
    reload()
  }, [reload])

  const start = useCallback((): void => {
    const planId = plan?.planId
    if (!planId || (phase !== 'idle' && phase !== 'reconfirm')) {
      return
    }
    loadGeneration.current += 1
    setPhase('running')
    void (async () => {
      let committed: Awaited<ReturnType<typeof window.api.murcottUninstall.commitPlan>>
      try {
        committed = await window.api.murcottUninstall.commitPlan(planId, (next, step) => {
          if (mountedRef.current) {
            applyPlan(next)
            setRunningStep(step)
          }
        })
      } catch (error) {
        console.error('[uninstall] failed to validate uninstall plan:', error)
        if (mountedRef.current) {
          setRunningStep(null)
          toast.error(failureDetail())
          setLoadFailed(true)
          setPhase(reviewPhase(plan))
        }
        return
      }
      if (!mountedRef.current) {
        return
      }
      if (committed.status === 'reconfirm') {
        review(committed.plan)
        return
      }
      applyPlan(committed.plan)
      setRunningStep(null)
      setPhase('done')
    })()
  }, [applyPlan, mountedRef, phase, plan, review])

  const retry = useCallback(
    (args: MurcottUninstallRunStepArgs): void => {
      const planId = plan?.planId
      if (!planId || phase !== 'done') {
        return
      }
      const keys = args.only?.map((id) => murcottUninstallRetryKey(args.step, id)) ?? [
        murcottUninstallRetryKey(args.step)
      ]
      setRetrying((prev) => new Set([...prev, ...keys]))
      const fold = (update: (current: MurcottUninstallPlan) => MurcottUninstallPlan): void => {
        if (mountedRef.current && planRef.current?.planId === planId) {
          // Into the latest plan, since retries can finish out of order.
          applyPlan(update(planRef.current))
        }
      }
      window.api.murcottUninstall
        .runStep({ ...args, planId })
        .then(
          (next) => {
            if (!mountedRef.current || planRef.current?.planId !== planId) {
              return
            }
            if (next.status === 'reconfirm') {
              review(next.plan)
              return
            }
            fold((current) => mergeMurcottUninstallStepResult(current, next.plan, args))
          },
          (error) => {
            console.error(`[uninstall] retry of ${args.step} failed:`, error)
            fold((current) => markMurcottUninstallStepFailed(current, args, failureDetail()))
          }
        )
        .finally(() => {
          if (mountedRef.current) {
            setRetrying((prev) => new Set([...prev].filter((key) => !keys.includes(key))))
          }
        })
    },
    [applyPlan, mountedRef, phase, plan, review]
  )

  const finish = useCallback(
    (action: MurcottUninstallFinishAction): void => {
      const planId = plan?.planId
      if (!planId || phase !== 'done') {
        return
      }
      window.api.murcottUninstall
        .finish(action, planId)
        .then((updated) => {
          if (!updated || !mountedRef.current || planRef.current?.planId !== planId) {
            return
          }
          if (updated.planId === planId) {
            applyPlan(updated)
          } else {
            review(updated)
          }
        })
        .catch((error) => {
          console.error(`[uninstall] finish(${action}) failed:`, error)
          toast.error(translate('settings.uninstall.finishFailed', 'Murcott could not do that.'))
        })
    },
    [applyPlan, mountedRef, phase, plan, review]
  )

  return { plan, loadFailed, phase, runningStep, retrying, start, retry, reload, finish }
}
