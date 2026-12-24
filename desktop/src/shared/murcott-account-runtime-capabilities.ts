// Host-advertised: murcottAccount.* lets a client sign this host's Murcott account in and out.
export const MURCOTT_ACCOUNT_SERVER_SIGN_IN_RUNTIME_CAPABILITY =
  'murcott-account.server-sign-in.v1' as const

// Host-advertised: `murcottAccount.signIn.start` takes `approveInBrowser`, so nothing is pasted back.
export const MURCOTT_ACCOUNT_APPROVE_IN_BROWSER_RUNTIME_CAPABILITY =
  'murcott-account.server-sign-in.approve-in-browser.v1' as const
