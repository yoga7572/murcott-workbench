// The changes a person makes to files and branches day by day, as the page asks for them.
import { checkout, createBranch, switchBranch } from './branches.mjs'
import { blame, compareCommit, diffCommitFile } from './commit.mjs'
import { discard, discardMany, discardStaged } from './discard.mjs'
import { registerOperations } from './operations.mjs'
import { isBusy } from './index.mjs'
import { copyPath, deletePath, renamePath } from './move.mjs'
import { fetchRemote, pull, push } from './remote.mjs'
import { createFolder } from './write.mjs'

/** What the page asks for before it offers the commit graph, its branch filter, what to do with a commit, and who wrote a line. */
export const GIT_CAPABILITIES = ['git.commit-actions.v1', 'git.blame.v1', 'git.history-refs.v1', 'layout.git-graph-tab.v1']

/** `moved(place)` is told when a workspace is on another branch or commit than before. */
export function registerActions({ both, changing, inRepository, inWorktree, trash, moved }) {
  both('files.createDirNoClobber', changing((root, p) => createFolder(root, p.relativePath)))
  both('files.rename', changing(renamePath))
  both('files.copy', changing(copyPath))
  both('files.delete', changing((root, p) => deletePath(root, p, trash)))

  both('git.discard', inRepository((git, root, p) => discard(git, root, p.filePath, trash)))
  both('git.bulkDiscard', inRepository((git, root, p) => p.stagedPaths === undefined
    ? discardMany(git, root, p.filePaths, trash) : discardStaged(git, root, p.stagedPaths, trash)))

  // Also after a failure: git may have moved before a hook made it fail.
  const moving = answer => inRepository(async (git, root, p, _options, place) => {
    try { return await answer(git, root, p) } finally { moved(place) }
  })
  registerOperations({ both, moving, inRepository })
  both('git.switchBranch', moving((git, root, p) => switchBranch(git, root, p.target)))
  both('git.checkout', moving(checkout))
  both('git.createBranch', inRepository(createBranch))
  both('git.fetch', inRepository(fetchRemote))
  both('git.pull', moving(pull))
  both('git.fastForward', moving(pull))
  both('git.push', inRepository(push))
  both('git.mutationInFlight', inWorktree(root => ({ inFlight: isBusy(root) })))

  both('git.commitCompare', inRepository((git, root, p, options) => compareCommit(git, root, p.commitId, options)))
  both('git.commitDiff', inRepository(diffCommitFile))
  both('git.blame', inRepository(blame, () => ({ kind: 'unavailable' })))
}
