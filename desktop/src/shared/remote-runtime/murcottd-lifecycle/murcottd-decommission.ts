import type { MurcottdManagedRefusal } from './murcottd-managed-runtime'
import type { MurcottdDaemonRetirementVerdict } from './murcottd-stop-request'

export type MurcottdDecommissionResult =
  | {
      outcome: 'decommissioned'
      version: string
      /** The daemon's fate: `retired`, or kept with its terminals (`live`/`unverifiable`). */
      retirement: MurcottdDaemonRetirementVerdict
    }
  | MurcottdManagedRefusal
