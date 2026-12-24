// What the page can ask of a project and Murcott does not do yet. Whatever would change something is
// refused in words; whatever only reads answers "nothing" in the shape the page expects.
// Building one of these means registering it in rpc.mjs and taking its line out of here.
import { RpcError } from '../rpc/host.mjs'

const REFUSED = {
  'files.writeBase64': 'save a file',
  'files.writeBase64Chunk': 'save a file',
  'files.writeTerminalArtifact': 'save a file outside the workspace',
  'files.saveBegin': 'save a large file',
  'files.saveChunk': 'save a large file',
  'files.saveCommit': 'save a large file',
  'files.saveAbort': 'save a large file',
  'files.createDirNoClobber': 'create a folder',
  'files.rename': 'rename or move a file',
  'files.copy': 'duplicate a file',
  'files.delete': 'delete a file',
  'files.uploadBegin': 'copy files into the workspace',
  'files.uploadCommit': 'copy files into the workspace',
  'files.commitUpload': 'copy files into the workspace',
  'files.replaceWithUpload': 'replace a file',

  'git.discard': 'discard changes',
  'git.bulkDiscard': 'discard changes',
  'git.generateCommitMessage': 'write a commit message',
  'git.generatePullRequestFields': 'write a pull request description',
  'git.fetch': 'fetch from a remote',
  'git.pull': 'pull',
  'git.fastForward': 'fast-forward a branch',
  'git.push': 'push',
  'git.forkSync': 'sync a fork',
  'git.switchBranch': 'switch branches',
  'git.createBranch': 'create a branch',
  'git.checkout': 'check out a commit',
  'git.cherryPick': 'cherry-pick a commit',
  'git.revert': 'revert a commit',
  'git.rebaseFromBase': 'rebase a branch',
  'git.continueRebase': 'continue a rebase',
  'git.abortRebase': 'abort a rebase',
  'git.completeMerge': 'complete a merge',
  'git.abortMerge': 'abort a merge',
  'git.resolveConflict': 'resolve a conflict',
  'git.sequencerContinue': 'continue a cherry-pick or revert',
  'git.sequencerAbort': 'abort a cherry-pick or revert',
  'git.syncLocalBaseBranch': 'update the local base branch',
  'git.undoLocalBaseBranchSync': 'restore the local base branch',
  'git.taskFolderCommitMember': 'commit in a task folder',
  'git.taskFolderPushMember': 'push from a task folder',
  'git.taskFolderPushReviewedMember': 'push from a task folder',

  'repo.create': 'create a project',
  'repo.clone': 'clone a repository',
  'repo.cloneCancellable': 'clone a repository',
  'repo.cloneCancel': 'cancel a clone',
  'repo.addRemote': 'add a project on another machine',
  'repo.setBaseRef': 'change the base branch this way',
  'repo.setHidden': 'hide a project this way',
  'repo.saveSparsePreset': 'save a sparse checkout preset',
  'repo.removeSparsePreset': 'remove a sparse checkout preset',
  'repo.issueCommandWrite': 'save the issue command',

  'worktree.archive': 'archive a workspace this way',
  'worktree.restore': 'restore a workspace this way',
  'worktree.sleep': 'put a workspace to sleep',
  'worktree.forceDeleteBranch': 'delete a branch',
  // Only a plan, but one the page asks to have confirmed and carried out. An empty plan would look approved.
  'worktree.previewNestedRemoval': 'delete nested workspaces together',
  'worktree.adoptProvisionedRoot': 'use a workspace made on another machine',
  'worktree.runApprovedSetup': 'run a setup script',
  'worktree.teardownMissingTerminals': 'close the terminals of a missing workspace',
  'worktree.releaseBotHome': 'release a bot home',
  'worktree.autoName.retry': 'name a workspace automatically',
  'worktree.autoName.dismiss': 'dismiss a naming error'
}

const sentence = what => 'Murcott cannot do this yet: ' + what
const emptyDiff = { kind: 'text', originalContent: '', modifiedContent: '', originalIsBinary: false, modifiedIsBinary: false }
// The page has its own way of finding out when a host does not know the method.
const askAnotherWay = () => { throw new RpcError('method_not_found', 'Unknown method') }

const EMPTY = {
  'files.pathsExist': askAnotherWay,
  'files.hostPathsExist': askAnotherWay,
  'files.resolveTerminalPath': p => ({ worktree: p?.worktree ?? '', relativePath: null, absolutePath: null, exists: false, isDirectory: false }),
  'files.formatText': () => ({ kind: 'skipped' }),

  'git.commitCompare': p => ({ summary: { commitOid: String(p?.commitId ?? ''), parentOid: null, compareRef: String(p?.commitId ?? ''),
    baseRef: '', changedFiles: 0, status: 'error', errorMessage: sentence('show what a commit changed') }, entries: [] }),
  'git.commitDiff': () => emptyDiff,
  'git.taskFolderMemberDiff': () => emptyDiff,
  'git.taskFolderStatus': () => ({ workspaceRoot: '', repositories: [], totalChangedFiles: 0, scannedAt: Date.now() }),
  'git.submoduleStatus': () => ({ entries: [], conflictOperation: 'unknown' }),
  'git.blame': () => ({ kind: 'unavailable' }),
  // `complete: false`: nobody looked, so a deletion must not be told that nothing is at risk.
  'git.atRiskLocalFiles': () => ({ count: 0, samplePaths: [], paths: [], complete: false }),
  'git.mutationInFlight': () => ({ inFlight: false }),
  'git.localBaseBranchSyncStatus': () => ({ status: 'unknown' }),
  'git.discoverCommitMessageModels': () => ({ success: false, error: sentence('list the models of an agent') }),

  'repo.setupScriptImports': () => [],
  'repo.defaultCreateParent': askAnotherWay,
  'repo.issueCommandRead': () => ({ status: 'ok', localContent: null, sharedContent: null, effectiveContent: null, localFilePath: '', source: 'none' }),

  'worktree.resolvePrBase': () => ({ error: sentence('start from a pull request') }),
  'worktree.resolveMrBase': () => ({ error: sentence('start from a merge request') }),
  'worktree.resolveCallerParent': () => ({ reason: 'not_supported' })
}

export const REFUSED_METHODS = Object.keys(REFUSED), EMPTY_METHODS = Object.keys(EMPTY)

/** `both` registers a method for the page's plain calls and for the ones it can give up on. */
export function registerUnbuilt(both) {
  for (const [method, what] of Object.entries(REFUSED)) both(method, () => { throw new RpcError('not_built', sentence(what)) })
  for (const [method, answer] of Object.entries(EMPTY)) both(method, answer)
}
