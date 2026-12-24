// Plain-Node runtime entrypoint loaded by `murcott-shell serve --supervise` update helpers after electron-vite replaces out/main.
export { evaluateMurcottdActivation } from './activation/murcottd-activation-gate'
export {
  resolveMurcottdActivationReadinessTimeout,
  withMurcottdActivationLock
} from './activation/murcottd-activation-lock'
export {
  MURCOTTD_ACTIVATION_FILENAME,
  withActivatedVersion
} from './activation/murcottd-activation-record'
export { MURCOTTD_ACTIVATION_TRANSACTION_DIRNAME } from './activation/murcottd-activation-transaction'
export { captureMurcottdActivationSnapshot } from './activation/murcottd-activation-snapshot-capture'
export {
  readMurcottdCandidateProcess,
  murcottdCandidateWasLastOwner,
  stopRecordedMurcottdCandidate
} from './activation/murcottd-foreground-candidate-process'
export { putTransactionIncumbentBack } from './activation/murcottd-transaction-incumbent'
export {
  readMurcottdActivationRecord,
  readMurcottdActivationRecordStrict,
  writeMurcottdActivationRecord
} from './activation/murcottd-activation-record-store'
export { recoverInterruptedMurcottdActivation } from './activation/murcottd-activation-recovery'
export { writeMurcottdActivationTransaction } from './activation/murcottd-activation-transaction-store'
export {
  createMurcottdActivationTransaction,
  withMurcottdActivationCandidateProcess,
  withMurcottdActivationCandidateReady,
  withMurcottdActivationIncumbentStopped,
  withMurcottdActivationSnapshot
} from './activation/murcottd-activation-transaction-transitions'
export {
  initMurcottdHeldFenceTokenFile,
  MURCOTTD_HELD_FENCE_TOKENS_FILE_NAME
} from './activation/murcottd-held-fence-tokens'
export {
  murcottdSnapshotPath,
  recoverMurcottdIncumbent
} from './activation/murcottd-incumbent-recovery'
export { MURCOTTD_SHUTDOWN_DEADLINE_MS } from '../murcottd/host-lifecycle/managed-stop/murcottd-stop-deadlines'
export { resolveMurcottdSlotIdentity } from './activation/murcottd-recovery-slot'
export { rollBackUnchangedMurcottdActivation } from './activation/murcottd-unchanged-state-rollback'
export { murcottdSnapshotsRoot } from './host-state/murcottd-snapshot-room'
export { execMurcottdStateMutationOr } from './host-state/murcottd-state-mutation-exec'
export {
  captureMurcottdStateSnapshotCommand,
  murcottdSnapshotDirName,
  parseMurcottdSnapshotCapture
} from './host-state/murcottd-state-snapshot'
export { murcottdSnapshotFailureReason } from './host-state/murcottd-state-snapshot-space'
export { createLocalMurcottdHostTransport } from './install/murcottd-local-host-transport'
export { readRemoteMurcottdBuildHash } from './install/murcottd-remote-build-hash'
export { gcOldMurcottdVersions } from './install/murcottd-remote-gc'
export { murcottdRemoteBaseDir } from './install/murcottd-remote-windows-node'
export { acquireProfileStateMaintenance } from '../persistence/profile-state/access/profile-state-access'
export {
  MURCOTTD_INSTALL_MODEL,
  remoteInstallVersionDirRegex
} from './install/remote-install-model'
export { gcRemoteNodeRuntimeStore } from './install/remote-node-runtime-store-gc'
export {
  computeRemoteInstallDir,
  isRemoteInstallComplete
} from './install/remote-versioned-install'
export { getRemoteHostPlatform } from '../ssh/remote-host/ssh-remote-platform'
