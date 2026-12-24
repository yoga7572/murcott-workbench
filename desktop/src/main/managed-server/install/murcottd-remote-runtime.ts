import {
  MURCOTTD_BUILD_TARGET_FILENAME,
  MURCOTTD_LAUNCHER_FILENAME,
  MURCOTTD_SERVER_ENTRY_FILENAME,
  MURCOTTD_NODE_RUNTIME_DIR_PREFIX,
  MURCOTTD_NODE_RUNTIME_MARKER_FILENAME,
  MURCOTTD_NODE_RUNTIME_POSIX_EXECUTABLE,
  MURCOTTD_RUNTIMES_DIRNAME,
  murcottdBunRuntimeFilename
} from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { MURCOTTD_STANDALONE_POSIX_EXECUTABLE } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-standalone-executable'
import { assertPosixMurcottdHost } from './murcottd-remote-host-support'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

// Assign the long slot path once to reduce command size on the wire.
function assignMurcottdSlot(directory: string): string {
  return `murcottd_slot=${quotePosixShell(directory.replace(/\/+$/, ''))}; `
}

// Rollback must still accept legacy single-entry slots; standalone binaries need no script entry.
export function selectMurcottdSlotEntryCommand(
  host: RemoteHostPlatform,
  directory: string
): string {
  assertPosixMurcottdHost(host)
  const standalone = `"$murcottd_slot"/${quotePosixShell(MURCOTTD_STANDALONE_POSIX_EXECUTABLE)}`
  const server = `"$murcottd_slot"/${quotePosixShell(MURCOTTD_SERVER_ENTRY_FILENAME)}`
  const launcher = `"$murcottd_slot"/${quotePosixShell(MURCOTTD_LAUNCHER_FILENAME)}`
  return (
    `${assignMurcottdSlot(directory)}` +
    `if [ -x ${standalone} ]; then murcottd_entry=; ` +
    `elif [ -f ${server} ]; then murcottd_entry=${server}; else murcottd_entry=${launcher}; fi`
  )
}

/** Set $murcottd_runtime or exit 78; callers decide what an absent marker means. */
export function murcottdNodeSlotRuntimeCommand(
  host: RemoteHostPlatform,
  directory: string,
  dirVar?: string
): string {
  assertPosixMurcottdHost(host)
  const slotVar = dirVar ?? 'murcottd_slot'
  const nodeMarker = `"$${slotVar}"/${quotePosixShell(MURCOTTD_NODE_RUNTIME_MARKER_FILENAME)}`
  const nodeRuntimePrefix = `"\${${slotVar}%/*}"/${quotePosixShell(
    `${MURCOTTD_RUNTIMES_DIRNAME}/${MURCOTTD_NODE_RUNTIME_DIR_PREFIX}`
  )}`
  const nodeExecutable = quotePosixShell(`/${MURCOTTD_NODE_RUNTIME_POSIX_EXECUTABLE}`)
  return (
    `${dirVar ? '' : assignMurcottdSlot(directory)}murcottd_node_sha=$(cat ${nodeMarker}) || exit 78; ` +
    // The digest becomes a path segment; reject non-SHA256 values.
    // Leading ( keeps the case pattern parseable inside command substitution.
    'case "$murcottd_node_sha" in ("" | *[!0-9a-f]*) exit 78;; esac; ' +
    '[ "${#murcottd_node_sha}" -eq 64 ] || exit 78; ' +
    `murcottd_runtime=${nodeRuntimePrefix}"$murcottd_node_sha"${nodeExecutable}; ` +
    '[ -x "$murcottd_runtime" ] || exit 78; '
  )
}

/** Keeps address space small under RLIMIT_AS: undici's WASM memory otherwise reserves 4-9 GiB (#37538).
 * Caps any WASM memory in murcottd at 64 MiB. Pinned Node only: older host Node rejects the flag. */
const MURCOTTD_PINNED_NODE_FLAGS = '--disable-wasm-trap-handler --wasm-max-mem-pages=1024'

/** Also sets $murcottd_runtime_flags. Legacy host Node fallback must never hide an incomplete Node or Bun slot. */
export function selectMurcottdSlotRuntimeCommand(
  host: RemoteHostPlatform,
  directory: string,
  legacyNodePath: string,
  options: { dirVar?: string } = {}
): string {
  assertPosixMurcottdHost(host)
  const inDir = (name: string): string =>
    options.dirVar
      ? `"$${options.dirVar}"/${quotePosixShell(name)}`
      : quotePosixShell(joinRemotePath(host, directory, name))
  const standalone = inDir(MURCOTTD_STANDALONE_POSIX_EXECUTABLE)
  const nodeMarker = inDir(MURCOTTD_NODE_RUNTIME_MARKER_FILENAME)
  const runtime = inDir(murcottdBunRuntimeFilename(host.os))
  const target = inDir(MURCOTTD_BUILD_TARGET_FILENAME)
  return (
    // One compound command: launch chains it with && after cd.
    `if [ -x ${standalone} ]; then murcottd_runtime=${standalone}; murcottd_runtime_flags=; ` +
    `elif [ -e ${nodeMarker} ]; then ${murcottdNodeSlotRuntimeCommand(host, directory, options.dirVar)}` +
    `murcottd_runtime_flags=${quotePosixShell(MURCOTTD_PINNED_NODE_FLAGS)}; ` +
    `elif [ -e ${target} ] || [ -e ${runtime} ]; then ` +
    `[ -x ${runtime} ] || exit 78; murcottd_runtime=${runtime}; murcottd_runtime_flags=; ` +
    `else murcottd_runtime=${quotePosixShell(legacyNodePath)}; murcottd_runtime_flags=; fi`
  )
}
