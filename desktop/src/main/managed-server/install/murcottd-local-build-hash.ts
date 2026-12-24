import { join } from 'node:path'
import { hashMurcottdLauncher } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-build-identity'
import { MURCOTTD_LAUNCHER_FILENAME } from '../../../shared/remote-runtime/murcottd-distribution/murcottd-artifacts'

export function computeLocalMurcottdBuildHash(localMurcottdDir: string): string {
  return hashMurcottdLauncher(join(localMurcottdDir, MURCOTTD_LAUNCHER_FILENAME))
}
