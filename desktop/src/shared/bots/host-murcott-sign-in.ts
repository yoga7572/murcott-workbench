// How a bot's host that isn't signed in to Murcott Cloud reads, and how it signs in. A headless Murcott server has
// no Settings of its own: it signs in with `murcott-shell auth login` there, or from the bot's Connectors tab
// in Murcott on the owner's computer, which runs the same sign-in on the server.

/**
 * Whether a host's link to Murcott Cloud waits on its Murcott sign-in: signed out, or signed in with a sign-in
 * Murcott Cloud refuses (`needs-sign-in`). Either way nothing reaches its bots until it signs in again.
 */
export function murcottCloudNeedsSignIn(status: string | null | undefined): boolean {
  return status === 'signed-out' || status === 'needs-sign-in'
}

/** The headless Murcott server's hostname, as `murcott-shell auth login` and its approval page name it; null on a
 *  computer with Murcott's window, which signs in from its own Settings; undefined when an older host
 *  didn't say which it is. */
export type MurcottSignInServer = string | null | undefined

/** "This computer" or "This Murcott server (box1)". */
export function thisHost(server: MurcottSignInServer): string {
  return server ? `This Murcott server (${server})` : 'This computer'
}

/** "This computer isn't signed in to Murcott Cloud" (signed out, or a sign-in Murcott Cloud refuses), or
 *  "This Murcott server (box1) isn't signed in to Murcott Cloud". */
export function hostNotSignedIn(server: MurcottSignInServer): string {
  return `${thisHost(server)} isn't signed in to Murcott Cloud`
}

/**
 * How a headless server signs in, for the bot to relay (`bot`) or for its owner to read (`owner`);
 * null on a computer with Murcott's window. Only the owner signs in: whoever approves picks the account.
 */
export function serverSignInSteps(
  server: MurcottSignInServer,
  botName: string,
  reader: 'bot' | 'owner'
): string | null {
  if (!server) {
    return null
  }
  // A sign-in Murcott Cloud refuses is still signed in on the server, where only --switch starts again.
  const command = `\`murcott-shell auth login\` in a terminal on ${server} (\`murcott-shell auth login --switch\` if it says the server is already signed in)`
  return reader === 'bot'
    ? `Your owner can sign it in by running ${command}, or with Sign in on ${botName}'s Connectors tab in Murcott on their computer.`
    : `Run ${command}, or use Sign in on ${botName}'s Connectors tab in Murcott on your computer.`
}

/** For a host that didn't say whether it has a window (an older one): how it signs in if it has none. */
export function unknownHostSignInHint(server: MurcottSignInServer): string | null {
  return server === undefined
    ? 'On a server with no Murcott window, `murcott-shell auth login` on it signs it in.'
    : null
}

/** `text`, then how a headless server signs in when the host is one. */
export function withServerSignInSteps(
  text: string,
  server: MurcottSignInServer,
  botName: string,
  reader: 'bot' | 'owner'
): string {
  const steps = serverSignInSteps(server, botName, reader)
  return steps ? `${text} ${steps}` : text
}
