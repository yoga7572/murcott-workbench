import { BrowserWindow, dialog, type WebContents } from 'electron'
import { relaunchApp, type AppRelaunchReason } from '../../startup/quit/app-relaunch'
import { quitProcess } from '../../startup/quit/process-quit-request'
import { translateMain } from '../../i18n/main-i18n'
import type { MurcottProfileAppExit } from '../../../shared/murcott-profiles/murcott-profiles'

type ProfileRelaunchReason = Extract<AppRelaunchReason, `profile-${string}`>

export type ProfileReopenNotice = 'profile-switched' | 'project-moved'

async function showReopenMurcottNotice(
  sender: WebContents,
  notice: ProfileReopenNotice
): Promise<void> {
  const window = sender.isDestroyed() ? null : BrowserWindow.fromWebContents(sender)
  // Skip headless and hidden windows so the notice cannot hold the quit open unseen.
  if (!window?.isVisible()) {
    return
  }
  const title =
    notice === 'profile-switched'
      ? translateMain('murcottProfiles.reopenNotice.switchedTitle', 'Profile switched')
      : translateMain('murcottProfiles.reopenNotice.movedTitle', 'Project moved')
  await dialog.showMessageBox(window, {
    type: 'info',
    buttons: [translateMain('murcottProfiles.reopenNotice.okButton', 'OK')],
    defaultId: 0,
    title,
    message: title,
    detail: translateMain('murcottProfiles.reopenNotice.detail', 'Reopen Murcott to finish.')
  })
}

/** Pass reopenNotice only when the change committed; a failed relaunch then tells the user to reopen Murcott. */
export function scheduleProfileRelaunch(
  reason: ProfileRelaunchReason,
  sender: WebContents,
  reopenNotice?: ProfileReopenNotice
): MurcottProfileAppExit {
  if (!sender.isDestroyed()) {
    sender.send('app:restart-committed')
  }
  // Normal quit preserves renderer scrollback, PTY teardown, stats flush and final daemon checkpoints.
  const scheduleQuit = (): void => {
    setTimeout(quitProcess, 150)
  }
  try {
    relaunchApp(reason)
  } catch {
    // The profile change cannot be undone, so Murcott still quits; relaunchApp recorded the failure.
    if (reopenNotice) {
      void showReopenMurcottNotice(sender, reopenNotice)
        .catch(() => {})
        .then(scheduleQuit)
    } else {
      scheduleQuit()
    }
    return 'relaunch-failed'
  }
  scheduleQuit()
  return 'relaunching'
}
