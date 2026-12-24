/** murcott-shell serve probes node-pty separately to choose Electron before handing off to an murcottd that cannot start.
 * Print one JSON line and exit 0 for every verdict. */
export const MURCOTTD_NATIVE_PREFLIGHT_FLAG = '--murcottd-native-preflight'
const REPORT_TYPE = 'murcottd_native_preflight'

export type MurcottdNativePreflightReport = {
  type: typeof REPORT_TYPE
  status: 'ok' | 'degraded' | 'blocked' | 'unverifiable'
  reason: string | null
}

export function formatMurcottdNativePreflightReport(
  status: MurcottdNativePreflightReport['status'],
  reason: string | null
): string {
  return JSON.stringify({ type: REPORT_TYPE, status, reason })
}

export function parseMurcottdNativePreflightReport(
  output: string
): MurcottdNativePreflightReport | null {
  for (const line of output.split(/\r?\n/u).toReversed()) {
    try {
      const parsed: unknown = JSON.parse(line)
      if (
        parsed &&
        typeof parsed === 'object' &&
        'type' in parsed &&
        parsed.type === REPORT_TYPE &&
        'status' in parsed &&
        (parsed.status === 'ok' ||
          parsed.status === 'degraded' ||
          parsed.status === 'blocked' ||
          parsed.status === 'unverifiable')
      ) {
        const reason =
          'reason' in parsed && typeof parsed.reason === 'string' ? parsed.reason : null
        return { type: REPORT_TYPE, status: parsed.status, reason }
      }
    } catch {}
  }
  return null
}
