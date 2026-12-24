import {
  MURCOTT_APP_RESTART_ABORTED_EVENT,
  MURCOTT_APP_RESTART_STARTED_EVENT,
  MURCOTT_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT,
  MURCOTT_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT
} from '../../../../shared/updater/updater-renderer-events'
import { MURCOTT_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT } from '../../../../shared/app-lifecycle/shutdown/renderer-shutdown-events'

let intentionalAppRestartInProgress = false

export function isIntentionalAppRestartInProgress(): boolean {
  return intentionalAppRestartInProgress
}

export function registerUpdaterBeforeUnloadBypass(): () => void {
  const markInProgress = (): void => {
    intentionalAppRestartInProgress = true
  }
  const clearInProgress = (): void => {
    intentionalAppRestartInProgress = false
  }

  window.addEventListener(MURCOTT_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT, markInProgress)
  window.addEventListener(MURCOTT_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT, clearInProgress)
  window.addEventListener(MURCOTT_APP_RESTART_STARTED_EVENT, markInProgress)
  window.addEventListener(MURCOTT_APP_RESTART_ABORTED_EVENT, clearInProgress)
  window.addEventListener(MURCOTT_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT, clearInProgress)

  return () => {
    window.removeEventListener(MURCOTT_UPDATER_QUIT_AND_INSTALL_STARTED_EVENT, markInProgress)
    window.removeEventListener(MURCOTT_UPDATER_QUIT_AND_INSTALL_ABORTED_EVENT, clearInProgress)
    window.removeEventListener(MURCOTT_APP_RESTART_STARTED_EVENT, markInProgress)
    window.removeEventListener(MURCOTT_APP_RESTART_ABORTED_EVENT, clearInProgress)
    window.removeEventListener(MURCOTT_RENDERER_SHUTDOWN_CHECKPOINT_ABORTED_EVENT, clearInProgress)
    // HMR can re-register listeners; cleanup must reset the flag so failed restarts cannot suppress later unsaved-change prompts.
    intentionalAppRestartInProgress = false
  }
}
