export const MURCOTTD_PAIRING_REPAIR_FAILED_CODE = 'murcottd_pairing_repair_failed'

export class MurcottdManagedPairingRepairFailedError extends Error {
  readonly code = MURCOTTD_PAIRING_REPAIR_FAILED_CODE
  constructor(reason: string) {
    super(
      `${MURCOTTD_PAIRING_REPAIR_FAILED_CODE}: the Murcott server on this host no longer accepts this ` +
        `computer, and Murcott couldn't pair with it again over SSH: ${reason}. Nothing on the host ` +
        `was stopped; its terminals can't be verified until Murcott pairs again. Connect again to retry.`
    )
    this.name = 'MurcottdManagedPairingRepairFailedError'
  }
}
