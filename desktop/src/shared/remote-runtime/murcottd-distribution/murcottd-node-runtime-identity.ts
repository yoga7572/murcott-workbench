import { NODE_RUNTIME_PIN } from '../../node-runtime/node-runtime-pin'
import type { MurcottdPreflightRuntimeIdentity } from './murcottd-profile-preflight'

/** What a Node slot's candidate must report: the pinned runtime, never a host Node. */
export const MURCOTTD_NODE_RUNTIME_IDENTITY: MurcottdPreflightRuntimeIdentity = {
  runtime: 'node',
  runtimeVersion: NODE_RUNTIME_PIN.version
}
