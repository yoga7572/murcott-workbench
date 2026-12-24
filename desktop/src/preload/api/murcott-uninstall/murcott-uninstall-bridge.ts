import { ipcRenderer } from 'electron'
import type {
  MurcottUninstallCommitPlanResult,
  MurcottUninstallFinishAction,
  MurcottUninstallPlan,
  MurcottUninstallRunStepArgs,
  MurcottUninstallStep
} from '../../../shared/uninstall/murcott-uninstall-types'
import type { PreloadApi } from '../../api-types'

export const murcottUninstallApi = {
  getPlan: (): Promise<MurcottUninstallPlan> => ipcRenderer.invoke('murcottUninstall:getPlan'),
  commitPlan: async (planId, onProgress): Promise<MurcottUninstallCommitPlanResult> => {
    const listener = (
      _event: Electron.IpcRendererEvent,
      plan: MurcottUninstallPlan,
      step: MurcottUninstallStep
    ): void => {
      if (plan.planId === planId) {
        onProgress(plan, step)
      }
    }
    ipcRenderer.on('murcottUninstall:progress', listener)
    try {
      return await ipcRenderer.invoke('murcottUninstall:commitPlan', planId)
    } finally {
      ipcRenderer.removeListener('murcottUninstall:progress', listener)
    }
  },
  runStep: (
    args: MurcottUninstallRunStepArgs & { planId: string }
  ): Promise<MurcottUninstallCommitPlanResult> =>
    ipcRenderer.invoke('murcottUninstall:runStep', args),
  finish: (
    action: MurcottUninstallFinishAction,
    planId: string
  ): Promise<MurcottUninstallPlan | null> =>
    ipcRenderer.invoke('murcottUninstall:finish', action, planId)
} satisfies PreloadApi['murcottUninstall']
