import { MURCOTTD_LAUNCHER_FILENAME } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import { MURCOTTD_BUILD_HASH_FILENAME } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-build-identity'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import {
  execMurcottdRemote,
  type MurcottdRemoteExecTarget
} from './murcottd-remote-runtime-control'
import { murcottdWindowsSlotOpCommand } from './murcottd-remote-windows-node'
import { remoteSha256Command } from './remote-sha256-command'
import { MURCOTTD_BUILD_HASH_MARKER as BUILD_HASH_MARKER } from '../host-state/murcottd-windows-host-script'
import {
  isWindowsRemoteHost,
  joinRemotePath,
  type RemoteHostPlatform
} from '../../ssh/remote-host/ssh-remote-platform'

export async function readRemoteMurcottdBuildHash(
  target: MurcottdRemoteExecTarget,
  remoteInstallDir: string
): Promise<string> {
  const output = await execMurcottdRemote(
    target,
    remoteMurcottdBuildHashCommand(target.host, remoteInstallDir)
  )
  const match = output.match(new RegExp(`${BUILD_HASH_MARKER}\\s+([a-fA-F0-9]{16})`, 'u'))
  if (!match?.[1]) {
    throw new Error('Could not verify the installed murcottd build hash.')
  }
  return match[1].toLowerCase()
}

export function remoteMurcottdBuildHashCommand(
  host: RemoteHostPlatform,
  remoteInstallDir: string
): string {
  if (isWindowsRemoteHost(host)) {
    return murcottdWindowsSlotOpCommand(host, remoteInstallDir, 'build-hash', [
      joinRemotePath(host, remoteInstallDir, MURCOTTD_LAUNCHER_FILENAME)
    ])
  }
  const buildHashPath = quotePosixShell(
    joinRemotePath(host, remoteInstallDir, MURCOTTD_BUILD_HASH_FILENAME)
  )
  const standalonePath = quotePosixShell(joinRemotePath(host, remoteInstallDir, 'murcottd'))
  const path = quotePosixShell(joinRemotePath(host, remoteInstallDir, MURCOTTD_LAUNCHER_FILENAME))
  // Prefer precomputed `.build-hash` for standalone Bun slots (avoids hashing a ~95 MB binary over SSH);
  // fall back to sha256sum/shasum on the launcher or standalone executable.
  return [
    `if [ -f ${standalonePath} ] && [ -r ${buildHashPath} ]; then`,
    `murcott_hash=$(tr -d '\\r\\n' < ${buildHashPath});`,
    `case "$murcott_hash" in [0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F][0-9a-fA-F]) printf '%s %s\\n' ${quotePosixShell(BUILD_HASH_MARKER)} "$murcott_hash"; exit 0;; esac; fi;`,
    `if [ -f ${standalonePath} ] && [ -r ${standalonePath} ]; then murcott_target=${standalonePath};`,
    `elif [ -f ${path} ] && [ -r ${path} ]; then murcott_target=${path}; else exit 1; fi;`,
    `murcott_hash=$(${remoteSha256Command('"$murcott_target"')});`,
    `case "$murcott_hash" in [0-9a-fA-F][0-9a-fA-F]*) printf '%s %.16s\\n' ${quotePosixShell(BUILD_HASH_MARKER)} "$murcott_hash";; esac`
  ].join(' ')
}
