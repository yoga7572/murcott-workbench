import {
  MURCOTTD_NODE_RUNTIME_DIR_PREFIX,
  MURCOTTD_NODE_RUNTIME_POSIX_EXECUTABLE,
  MURCOTTD_RUNTIMES_DIRNAME
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { MURCOTTD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-executable'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { RELAY_REMOTE_DIR } from './remote-install-root'
import { MURCOTTD_MACHINE_HOMES_DIRNAME } from '../host-state/murcottd-machine-home'

/** POSIX shell glob words for murcottd's pinned Node runtimes; machine homes may hold other architectures, so callers must self-test each match. */
export function murcottdPosixNodeRuntimeGlobs(): [string, string] {
  const store = `${RELAY_REMOTE_DIR}/${MURCOTTD_RUNTIMES_DIRNAME}/${MURCOTTD_NODE_RUNTIME_DIR_PREFIX}`
  const executable = `/${MURCOTTD_NODE_RUNTIME_POSIX_EXECUTABLE}`
  const machineStores = `${RELAY_REMOTE_DIR}/${MURCOTTD_MACHINE_HOMES_DIRNAME}/`
  return [
    `"$HOME"/${quotePosixShell(store)}*${quotePosixShell(executable)}`,
    `"$HOME"/${quotePosixShell(machineStores)}*/${quotePosixShell(store)}*${quotePosixShell(executable)}`
  ]
}

/** POSIX shell glob words for installed standalone Bun `murcottd` slots (used by stdio bridge when no Node store is present). */
export function murcottdPosixStandaloneBinaryGlobs(): [string, string] {
  const base = `${RELAY_REMOTE_DIR}/`
  const executable = `/${MURCOTTD_STANDALONE_POSIX_EXECUTABLE}`
  const machineStores = `${RELAY_REMOTE_DIR}/${MURCOTTD_MACHINE_HOMES_DIRNAME}/`
  return [
    `"$HOME"/${quotePosixShell(base)}*${quotePosixShell(executable)}`,
    `"$HOME"/${quotePosixShell(machineStores)}*/${quotePosixShell(base)}*${quotePosixShell(executable)}`
  ]
}
