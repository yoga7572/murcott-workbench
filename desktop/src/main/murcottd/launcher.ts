import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { MURCOTTD_SERVER_ENTRY_FILENAME } from '../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'
import {
  assertMurcottdServerRuntime,
  handoffToBundledMurcottd
} from './runtime-launch/murcottd-bundled-runtime'
import { MURCOTTD_EXIT_CONFIGURATION } from './serve-startup/murcottd-configuration-exit'
import { enableManagedMurcottdCompileCache } from './runtime-launch/murcottd-compile-cache'

declare const MURCOTTD_SERVER_SHA256: string

let loadServer: (() => void) | undefined

try {
  if (!handoffToBundledMurcottd()) {
    assertMurcottdServerRuntime()
    const entry = realpathSync(process.argv[1] ?? __filename)
    const server = join(dirname(entry), MURCOTTD_SERVER_ENTRY_FILENAME)
    if (
      createHash('sha256').update(readFileSync(server)).digest('hex') !== MURCOTTD_SERVER_SHA256
    ) {
      throw new Error('The Murcott server does not match its launcher')
    }
    loadServer = () => {
      enableManagedMurcottdCompileCache(dirname(entry))
      createRequire(entry)(server)
    }
  }
} catch (error) {
  console.error('murcottd: failed to launch:', error)
  process.exit(MURCOTTD_EXIT_CONFIGURATION)
}

loadServer?.()
