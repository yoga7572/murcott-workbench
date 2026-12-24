// Stage pinned Node and a content-addressed host script so Windows operations share verified bytes without replacing running clients' code.
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import type { NodeRuntimeTarget } from '../../../shared/node-runtime/node-runtime-pin'
import { ensureRemoteMurcottdNodeRuntime } from '../install/murcottd-remote-node-runtime'
import {
  installMurcottdWindowsHostScript,
  murcottdRemoteBaseDir
} from '../install/murcottd-remote-windows-node'
import { materializeNodeRuntimeArchive } from '../../node-runtime/pinned-runtime-materializer'
import type { MurcottdHostTransport } from '../install/murcottd-host-transport'
import { joinRemotePath, type RemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

export async function prepareWindowsMurcottdHost(options: {
  conn: MurcottdHostTransport
  host: RemoteHostPlatform
  remoteHome: string
  serverTarget: NodeRuntimeTarget
  signal?: AbortSignal
}): Promise<void> {
  const baseDir = murcottdRemoteBaseDir(options.host, options.remoteHome)
  await ensureRemoteMurcottdNodeRuntime({
    conn: options.conn,
    host: options.host,
    // The runtime store is a sibling of slots; only this synthetic slot's parent is used.
    slotDir: joinRemotePath(options.host, baseDir, 'murcottd-host'),
    target: options.serverTarget,
    archivePath: () =>
      materializeNodeRuntimeArchive(
        options.serverTarget,
        join(getAppEnvironment().getPath('userData'), 'murcottd-artifacts'),
        { signal: options.signal }
      ),
    signal: options.signal
  })
  await installMurcottdWindowsHostScript(options, baseDir)
}
