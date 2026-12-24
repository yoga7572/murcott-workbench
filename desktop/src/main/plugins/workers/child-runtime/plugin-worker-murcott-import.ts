// No `node:module` import here: `murcott-shell plugin test` loads this on Node 20.6, which has no registerHooks.

export const isMurcottSpecifier = (specifier: string): boolean =>
  specifier === 'murcott' || specifier.startsWith('murcott/')

/** Why a worker cannot import `murcott` at run time; `murcott-shell plugin test` says the same. */
export function pluginWorkerMurcottImportMessage(specifier: string): string {
  return `cannot import "${specifier}" at run time: it only provides types. Write \`import type { MurcottWorkerApi } from 'murcott/worker'\` and use the \`murcott\` object passed to activate(murcott).`
}
