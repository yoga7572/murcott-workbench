import { hostname } from 'node:os'
import type { MurcottSignInServer } from '../../shared/bots/host-murcott-sign-in'

/** This host's name for its signed-out copy when it is a headless Murcott server (`murcott-shell serve`, murcottd),
 *  as `murcott-shell auth login` names it; null on a computer with Murcott's window. */
export function murcottSignInServer(runtime: {
  servesWithoutWindow(): boolean
}): MurcottSignInServer {
  return runtime.servesWithoutWindow() ? hostname().slice(0, 256) : null
}
