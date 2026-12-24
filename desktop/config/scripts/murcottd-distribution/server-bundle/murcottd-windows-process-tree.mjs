import { copyFileSync, lstatSync } from 'node:fs'
import { join } from 'node:path'
import { MURCOTTD_WINDOWS_PROCESS_TREE_FILENAME } from '../../../../src/shared/remote-runtime/murcottd-distribution/murcottd-artifacts.ts'
import {
  windowsProcessTreeAddonDefect,
  windowsProcessTreeAddonPath
} from '../../native-build/windows/windows-process-tree-gyp-rebuild.mjs'

export function stageMurcottdWindowsProcessTree(
  root,
  outputDir,
  target,
  host = { platform: process.platform, arch: process.arch }
) {
  if (!target.startsWith('win32-')) {
    return
  }
  const arch = target.slice('win32-'.length)
  let source = join(
    root,
    '.build',
    'windows-process-tree',
    arch,
    MURCOTTD_WINDOWS_PROCESS_TREE_FILENAME
  )
  // Ordinary Windows installs already compile this N-API addon for the host.
  if (target === `${host.platform}-${host.arch}` && !lstatSync(source, { throwIfNoEntry: false })) {
    source = windowsProcessTreeAddonPath(
      join(root, 'node_modules', '@vscode', 'windows-process-tree')
    )
  }
  // Either source may predate a patch (an earlier .build output or package build); stage only a current one.
  const defect = windowsProcessTreeAddonDefect(source, arch)
  if (defect !== null) {
    throw new Error(
      `Murcottd ${target} cannot stage the process reader at ${source}: ${defect}. On Windows, run: ` +
        `node config/scripts/native-build/windows/build-windows-process-tree-addon.mjs --arch=${arch}`
    )
  }
  copyFileSync(source, join(outputDir, MURCOTTD_WINDOWS_PROCESS_TREE_FILENAME))
}
