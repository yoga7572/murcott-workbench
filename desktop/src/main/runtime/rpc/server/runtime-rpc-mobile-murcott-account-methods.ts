/** The host's own Murcott account sign-in, which a phone runs on the host it names; spread into the
 *  execution-host routes. Signing in/out needs the same power as running commands on the host. */
export const MOBILE_MURCOTT_ACCOUNT_RPC_METHODS = [
  'murcottAccount.selectOrg',
  'murcottAccount.signIn.cancel',
  'murcottAccount.signIn.complete',
  'murcottAccount.signIn.start',
  'murcottAccount.signIn.wait',
  'murcottAccount.signOut',
  'murcottAccount.status',
  'murcottAccount.subscribe',
  'murcottAccount.unsubscribe'
] as const
