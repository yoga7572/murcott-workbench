import {
  murcottdActivationTransactionPath,
  parseMurcottdActivationTransaction,
  serializeMurcottdActivationTransaction,
  type MurcottdActivationTransaction
} from './murcottd-activation-transaction'
import {
  readBoundedMurcottdRemoteRecord,
  writeAtomicMurcottdRemoteRecord
} from '../install/murcottd-remote-record-file'
import type { MurcottdRemoteExecTarget } from '../install/murcottd-remote-runtime-control'
import { currentMurcottdFence } from './murcottd-activation-fence-scope'

const MURCOTTD_ACTIVATION_TRANSACTION_MAX_BYTES = 64 * 1024

type MurcottdActivationTransactionStoreOptions = MurcottdRemoteExecTarget & { remoteHome: string }

/** Only verified absence returns null; unreadable journals retain the fence. */
export async function readMurcottdActivationTransaction(
  options: MurcottdActivationTransactionStoreOptions
): Promise<MurcottdActivationTransaction | null> {
  const read = await readBoundedMurcottdRemoteRecord(
    options,
    murcottdActivationTransactionPath(options.host, options.remoteHome),
    MURCOTTD_ACTIVATION_TRANSACTION_MAX_BYTES
  )
  const parsed = parseMurcottdActivationTransaction(read.state === 'present' ? read.raw : null)
  if (parsed.state === 'unreadable') {
    throw new Error(`Cannot read this host's murcottd activation transaction: ${parsed.reason}`)
  }
  return parsed.state === 'ok' ? parsed.transaction : null
}

/** Stamp each write with its fence generation so release cannot delete another holder's journal. */
export function writeMurcottdActivationTransaction(
  options: MurcottdActivationTransactionStoreOptions,
  transaction: MurcottdActivationTransaction
): Promise<void> {
  const fenceToken = currentMurcottdFence()?.token
  return writeAtomicMurcottdRemoteRecord(
    options,
    murcottdActivationTransactionPath(options.host, options.remoteHome),
    serializeMurcottdActivationTransaction(
      fenceToken ? { ...transaction, fenceToken } : transaction
    )
  )
}
