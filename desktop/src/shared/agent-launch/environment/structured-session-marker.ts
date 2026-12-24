/** Nonidentifying child marker; current CLIs prefer injected session IDs. Retain it both for old children without IDs
 * and old CLIs that refuse by marker. A structured session has no pane: implicit guesses hit siblings and orchestration check is destructive by default. */
export const MURCOTT_STRUCTURED_SESSION_ENV = 'MURCOTT_STRUCTURED_SESSION'

export function hasStructuredSessionMarker(env: NodeJS.ProcessEnv = process.env): boolean {
  return (env[MURCOTT_STRUCTURED_SESSION_ENV] ?? '').length > 0
}
