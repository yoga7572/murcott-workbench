import { isThisComputerEnvironment } from '@/lib/files/os-open/this-computer-host'
import type { RuntimeFileOperationArgs } from '@/runtime/files/runtime-file-client-types'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { toWorktreeRelativePath } from '../../../../../shared/terminal/links/terminal-links'

/**
 * Whether files dragged in from this computer have to be copied to the workspace before they can be
 * opened. A file of the workspace itself, dragged in from Finder, is opened where it is.
 */
export function mustCopyDropBeforeOpening(
  {
    fileContext,
    worktreePath
  }: { fileContext: RuntimeFileOperationArgs; worktreePath?: string | null },
  paths: readonly string[]
): boolean {
  const { target, connectionId } = fileContext
  if (target.kind !== 'environment') {
    return Boolean(connectionId?.trim())
  }
  return !(
    worktreePath &&
    isThisComputerEnvironment(runtimeTargetEnvironmentId(target)) &&
    paths.every((path) => toWorktreeRelativePath(path, worktreePath))
  )
}
