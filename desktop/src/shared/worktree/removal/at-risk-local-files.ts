/** Git-ignored files `git worktree remove` would delete that exist nowhere else (.env, local config). */
export type WorktreeAtRiskLocalFiles = {
  /** Ignored files or whole ignored directories holding content the main checkout lacks. */
  count: number
  /** A few notable worktree-relative paths, `.env*` first; directories end in `/`. */
  samplePaths: string[]
  /** Sorted at-risk worktree-relative paths (up to path cap); absent on older hosts or compact summaries. */
  paths?: string[]
  /** False when a time or size cap or a failure cut the check short, so more files may be at risk. */
  complete: boolean
  /** Commits on no remote; absent when there are none, or no remote to push to. `branch`: a branch holds them. `commits`: the newest few. */
  unpushed?: { count: number; branch: boolean; commits?: { id: string; subject: string }[] }
  /** Programs in its terminals that deletion ends first; absent when none. Not `complete`: some terminal could not be told. */
  running?: { names: string[]; complete: boolean }
}

export function hasWorktreeAtRiskLocalFiles(files: WorktreeAtRiskLocalFiles): boolean {
  return files.count > 0 || !files.complete
}
