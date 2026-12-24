import type { OauthLoopbackOutcome } from '../../shared/oauth-loopback-ipc'
import { translateMain } from '../i18n/main-i18n'
import { murcottCallbackOutcome } from '../murcott-profiles/cloud-auth/profile-cloud-callback-page'

export const oauthLoopbackOutcomeHtml = ({ ok, heading, line }: OauthLoopbackOutcome): string =>
  murcottCallbackOutcome({
    ok,
    heading:
      heading ??
      (ok
        ? translateMain('bots.toolApp.signedIn', 'Signed in')
        : translateMain('auth.callback.couldNotSignIn', 'Couldn’t sign in')),
    line:
      line ??
      (ok
        ? translateMain(
            'auth.callback.closeTabReturnMurcott',
            'You can close this tab and return to Murcott.'
          )
        : translateMain('auth.callback.returnAndTryAgain', 'Return to Murcott and try again.'))
  })

export const oauthLoopbackHoldPendingHtml = (): string =>
  murcottCallbackOutcome({
    ok: null,
    heading: translateMain('auth.callback.finishingInMurcott', 'Finishing in Murcott'),
    line: translateMain(
      'auth.callback.checkInMurcott',
      'Return to Murcott to check whether sign-in completed.'
    )
  })

export const oauthLoopbackStrayMessage = (): string =>
  translateMain('auth.callback.nothingToFinish', 'Nothing to finish here. Return to Murcott.')
