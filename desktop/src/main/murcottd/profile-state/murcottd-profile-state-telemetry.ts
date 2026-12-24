import type { MurcottdProfileStateAuthoritySelection } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-health-types'

/** Exclude paths, profile IDs and serialized state from fleet telemetry. */
export type { MurcottdProfileStateAuthoritySelection }

type MurcottdProfileStateTelemetrySink = (line: string) => void

export function formatMurcottdProfileStateAuthoritySelected(
  selection: MurcottdProfileStateAuthoritySelection
): string {
  // Select fields explicitly so structural typing cannot leak extra runtime data.
  return `[murcottd-telemetry] ${JSON.stringify({
    event: 'profile_state_authority_selected',
    backend: selection.backend,
    classification: selection.classification,
    authority_mode: selection.authority_mode,
    runtime: selection.runtime,
    migrated: selection.migrated
  })}`
}

/** Use stderr without desktop dependencies; telemetry failures must not block serving. */
export function emitMurcottdProfileStateAuthoritySelected(
  selection: MurcottdProfileStateAuthoritySelection,
  sink: MurcottdProfileStateTelemetrySink = (line) => console.error(line)
): void {
  try {
    sink(formatMurcottdProfileStateAuthoritySelected(selection))
  } catch {}
}
