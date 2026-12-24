import type {
  MurcottUninstallCommitPlanResult,
  MurcottUninstallFinishAction,
  MurcottUninstallPlan,
  MurcottUninstallRunStepArgs,
  MurcottUninstallStep
} from '../../../shared/uninstall/murcott-uninstall-types'

export type MurcottUninstallApi = {
  /** Reopening Settings replays the result of a completed cleanup. */
  getPlan: () => Promise<MurcottUninstallPlan & { completed?: true }>
  /** Revalidate and run the entire confirmed plan, or ask to reconfirm. */
  commitPlan: (
    planId: string,
    onProgress: (plan: MurcottUninstallPlan, step: MurcottUninstallStep) => void
  ) => Promise<MurcottUninstallCommitPlanResult>
  /** Runs one step and returns the whole plan with that step's entries updated. */
  runStep: (
    args: MurcottUninstallRunStepArgs & { planId: string }
  ) => Promise<MurcottUninstallCommitPlanResult>
  finish: (
    action: MurcottUninstallFinishAction,
    planId: string
  ) => Promise<MurcottUninstallPlan | null>
}
