import { resolveMurcottdBindHost } from '../../../shared/remote-runtime/murcottd-lifecycle/murcottd-bind-address'
import { getPresentStringFlag } from '../../arguments/flags'
import { RuntimeClientError } from '../connection/types'

/** Convert a CLI bind value into the normalized literal address used by serve. */
export function resolveServeBindValue(raw: string): string {
  try {
    return resolveMurcottdBindHost(raw)
  } catch (error) {
    throw new RuntimeClientError(
      'invalid_argument',
      error instanceof Error ? error.message : `Invalid --bind value: ${raw}`
    )
  }
}

/** Return undefined only when the flag is absent; explicit empty values are invalid. */
export function getOptionalServeBind(flags: Map<string, string | boolean>): string | undefined {
  const raw = getPresentStringFlag(flags, 'bind')
  return raw === undefined ? undefined : resolveServeBindValue(raw)
}
