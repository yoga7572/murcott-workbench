import { getAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { botAccountSwitchBlocker } from '../bots/bot-account-switch-blocker'
import { MurcottAccountService } from '../murcott-profiles/murcott-account-service'
import { flushUnsavedCloudSessions } from '../murcott-profiles/cloud-session/profile-cloud-session-owner'
import {
  installMurcottServerSignIn,
  MurcottServerSignIn
} from '../murcott-profiles/murcott-server-sign-in'
import { GoogleConnect, installGoogleConnect } from '../google/google-connect'
import type { BotController } from '../bots/bot-controller'
import type { ConnectorCloud } from '../connector-cloud/connector-cloud'
import type { MurcottdRelay } from './murcottd-relay'
import type { BackendServiceCleanup } from '../backend/service-composition'
import { murcottdServedProfileId } from './murcottd-served-profile'
import type * as MurcottdConnector from './murcottd-connector'
import { scheduleTeamPolicyRefresh } from '../murcott-profiles/cloud-auth/team-policy-refresh'

/** The daemon's relay host and its Murcott account, which signs the relay in and out. */
export async function installMurcottdRelayAndAccount(
  runtime: Parameters<typeof installMurcottdMurcottAccount>[0],
  registerCleanup: (cleanup: BackendServiceCleanup) => void
): Promise<MurcottdRelay> {
  const { createMurcottdRelay } = await import('./murcottd-relay')
  const relay = createMurcottdRelay(registerCleanup)
  installMurcottdMurcottAccount(runtime, relay, registerCleanup)
  return relay
}

/** The daemon's connector host, loaded on first use like its relay. */
export async function installMurcottdConnectorHost(
  ...args: Parameters<typeof MurcottdConnector.installMurcottdConnector>
): Promise<ReturnType<typeof MurcottdConnector.installMurcottdConnector>> {
  const { installMurcottdConnector } = await import('./murcottd-connector')
  return installMurcottdConnector(...args)
}

/** murcottd's Murcott account: signed in only through a client that relays the code, never a browser here. */
export function installMurcottdMurcottAccount(
  runtime: {
    bots: Pick<BotController, 'list'>
    serveMurcottProfile: (profileId: string) => void
    getConnectorCloud: () => Pick<
      ConnectorCloud,
      'accountChanged' | 'signOutStarted' | 'signOutFinished' | 'signedIn'
    > | null
  },
  relay: Pick<MurcottdRelay, 'accountChanged' | 'signOutStarted'>,
  registerCleanup: (cleanup: BackendServiceCleanup) => void,
  /** The profile murcottd serves, chosen at startup. */
  profileId = murcottdServedProfileId()
): void {
  if (profileId) {
    runtime.serveMurcottProfile(profileId)
  }
  const account = new MurcottAccountService({
    openBrowser: async () => {
      throw new Error(
        'This server has no browser. Sign it in from a paired client or `murcott-shell auth login`.'
      )
    },
    accountBoundLinks: botAccountSwitchBlocker({
      bots: () => runtime.bots,
      profileId: () => profileId
    }),
    // A sign-out or switch on this server stops its relay and connector at once, as on the desktop.
    hooks: {
      onAuthMutation: () => {
        relay.accountChanged()
        runtime.getConnectorCloud()?.accountChanged()
      },
      onSignedIn: () => runtime.getConnectorCloud()?.signedIn(),
      onBeforeSignOut: () => {
        relay.signOutStarted()
        runtime.getConnectorCloud()?.signOutStarted()
      },
      onAfterSignOut: () => runtime.getConnectorCloud()?.signOutFinished()
    }
  })
  const server = new MurcottServerSignIn({ account })
  installMurcottServerSignIn(server)
  server.startDailyRefresh()
  registerCleanup(scheduleTeamPolicyRefresh(account))
  // A rotation saved only in memory would be replayed after restart and end the session family.
  getAppEnvironment().onWillQuit(flushUnsavedCloudSessions)
  registerCleanup(() => installMurcottServerSignIn(null))
  // No browser here: Google sign-in prints its link and takes the pasted address, or a paired desktop's.
  installGoogleConnect(new GoogleConnect())
  registerCleanup(() => installGoogleConnect(null))
}
