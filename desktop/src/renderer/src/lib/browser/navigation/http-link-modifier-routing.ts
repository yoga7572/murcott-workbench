/** Shift traditionally forces system browser; the inversion setting instead chooses the other destination when system is already default. */
export function resolveModifierRouting(
  modifierHeld: boolean,
  openLinksInApp: boolean,
  modifierInverts: boolean
): { wantsMurcott: boolean; wantsSystemBrowser: boolean } {
  if (!modifierHeld) {
    return { wantsMurcott: false, wantsSystemBrowser: false }
  }
  if (!modifierInverts) {
    return { wantsMurcott: false, wantsSystemBrowser: true }
  }
  return { wantsMurcott: !openLinksInApp, wantsSystemBrowser: openLinksInApp }
}
