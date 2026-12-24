import { getEditorFileReadContext } from '@/lib/editor/file-operations/editor-file-operation-owner'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { getRelativePathInsideRoot, joinGitFilePath } from '@/lib/path'
import { getRuntimeGitStatus } from '@/runtime/source-control/git/runtime-git-status-client'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import {
  getConnectionExecutionHostId,
  toRuntimeExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import { openUncommittedEntry } from '../../../right-sidebar/source-control/listing/open-uncommitted-entry'
import { useAppStore } from '../../../../store/index'
import type { NativeChatFileLinkContext } from './native-chat-file-link-context'

export type NativeChatFileGitChange =
  | { kind: 'changed'; entry: GitStatusEntry }
  /** Committed since, ignored, or outside the workspace. */
  | { kind: 'unchanged' }
  | { kind: 'not-a-repository' }
  /** A folder further down in a repository, or a linked worktree: git is not read from here. */
  | { kind: 'repository-elsewhere' }

export async function readNativeChatFileGitChange(
  absolutePath: string | null,
  context: NativeChatFileLinkContext
): Promise<NativeChatFileGitChange> {
  const { worktreeId, worktreePath, runtimeEnvironmentId } = context
  const { target, connectionId } = getEditorFileReadContext(
    useAppStore.getState(),
    { worktreeId, runtimeEnvironmentId },
    worktreePath
  )
  const status = await getRuntimeGitStatus(
    { target, worktreeId, worktreePath, connectionId },
    { includeLineStats: false, includeUpstreamStatus: false, includeOuterRepository: true }
  )
  if (status.readError) {
    if (/not a git repository/i.test(status.readError)) {
      return { kind: status.insideRepository ? 'repository-elsewhere' : 'not-a-repository' }
    }
    throw new Error(status.readError)
  }
  const path = absolutePath && getRelativePathInsideRoot(absolutePath, worktreePath)
  const entries = status.entries.filter((entry) => entry.path === path)
  // The unstaged side is what the file holds now.
  const entry = entries.find((candidate) => candidate.area !== 'staged') ?? entries[0]
  return entry ? { kind: 'changed', entry } : { kind: 'unchanged' }
}

/** A chat can be read beside another workspace (Activity), where an editor tab of its own would not show. */
function showWorkspace(context: NativeChatFileLinkContext): boolean {
  const { worktreeId, worktreePath, runtimeEnvironmentId } = context
  const state = useAppStore.getState()
  if (state.activeWorktreeId === worktreeId && state.activeView === 'terminal') {
    return true
  }
  const { target, connectionId } = getEditorFileReadContext(
    state,
    { worktreeId, runtimeEnvironmentId },
    worktreePath
  )
  return (
    activateAndRevealWorkspace(worktreeId, {
      // The diff tab is the surface, so activation must not start a terminal of its own.
      providesInitialSurface: true,
      executionHostId:
        target.kind === 'environment'
          ? toRuntimeExecutionHostId(target.environmentId)
          : getConnectionExecutionHostId(connectionId)
    }) !== false
  )
}

export function openNativeChatFileGitDiff(
  { entry }: Extract<NativeChatFileGitChange, { kind: 'changed' }>,
  context: NativeChatFileLinkContext
): void {
  const { worktreeId, worktreePath, runtimeEnvironmentId } = context
  if (!showWorkspace(context)) {
    return
  }
  const state = useAppStore.getState()
  const options = { preview: true, runtimeEnvironmentId }
  if (entry.conflictKind || entry.area === 'staged') {
    openUncommittedEntry(state, worktreeId, worktreePath, entry, options)
    return
  }
  // The changes list opens a new Markdown file as a page; here its diff was asked for.
  state.openDiff(
    worktreeId,
    joinGitFilePath(worktreePath, entry.path),
    entry.path,
    detectLanguage(entry.path),
    false,
    options
  )
}
