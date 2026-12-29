import { getDefaultWorkspaceSession } from '../../../../../shared/murcott-profiles/constants'
import { windowEditorGroups } from '../../../lib/workspace/persistence/window-editor-layout'
import { holdsEditorFileId } from '../../../../../shared/workspace-layout/editor-tabs/workspace-layout-editor-tab-file'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../../../../shared/workspace-session/workspace-session-state-types'
import { filterWorkspaceSessionTabs } from '../../../../../shared/workspace-session/workspace-session-tab-filter'
import {
  isThisComputerEnvironment,
  isThisComputerHost
} from '../../../lib/files/os-open/this-computer-host'

// The local host owns terminals, but only the window knows about files opened in its tree.
function windowEditors(session: WorkspaceSessionState): Partial<WorkspaceSessionState> {
  const openFilesByWorktree: Record<string, PersistedOpenFile[]> = {}
  const activeFileIdByWorktree: Record<string, string> = {}
  for (const [worktreeId, files] of Object.entries(session.openFilesByWorktree ?? {})) {
    const saved: PersistedOpenFile[] = []
    for (const file of files) {
      if (
        file.worktreeId !== worktreeId ||
        !isThisComputerEnvironment(file.runtimeEnvironmentId) ||
        file.isPreview ||
        file.isUntitled ||
        file.externalSshTargetId ||
        file.mirroredFromRuntimeSession ||
        file.dirtyDraftContent !== undefined ||
        file.liveTail
      ) {
        continue
      }
      const { filePath, relativePath, language, runtimeEnvironmentId, readOnly } = file
      saved.push({ filePath, relativePath, worktreeId, language, runtimeEnvironmentId, readOnly })
    }
    if (!saved.length) {
      continue
    }
    openFilesByWorktree[worktreeId] = saved
    const active = session.activeFileIdByWorktree?.[worktreeId]
    if (active && holdsEditorFileId({ worktreeId, editorFiles: saved }, active)) {
      activeFileIdByWorktree[worktreeId] = active
    }
  }
  const editors = filterWorkspaceSessionTabs(
    session,
    (worktreeId, tab) =>
      tab.contentType === 'editor' &&
      tab.worktreeId === worktreeId &&
      holdsEditorFileId({ worktreeId, editorFiles: openFilesByWorktree[worktreeId] }, tab.entityId)
  )
  const tabGroups = windowEditorGroups(session, editors)
  return {
    openFilesByWorktree,
    activeFileIdByWorktree,
    unifiedTabs: editors.unifiedTabs,
    tabGroups,
    tabGroupLayouts: editors.tabGroupLayouts,
    activeGroupIdByWorktree: editors.activeGroupIdByWorktree,
    activeTabTypeByWorktree: editors.activeTabTypeByWorktree
  }
}

export function sanitizeWebRuntimeWorkspaceSession(
  session: WorkspaceSessionState,
  hostId?: string | null
): WorkspaceSessionState {
  const defaults = getDefaultWorkspaceSession()
  return {
    ...defaults,
    ...(isThisComputerHost(hostId) ? windowEditors(session) : {}),
    // Host supplies live tabs; browser-persisted handles replay stale selectors after re-pair or host restart.
    activeRepoId: session.activeRepoId ?? null,
    activeWorktreeId: session.activeWorktreeId ?? null,
    browserUrlHistory: session.browserUrlHistory ?? defaults.browserUrlHistory,
    lastVisitedAtByWorktreeId: session.lastVisitedAtByWorktreeId
  }
}
