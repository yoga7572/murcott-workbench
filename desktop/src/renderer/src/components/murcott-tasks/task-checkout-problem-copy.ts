import type { Translate } from '@/i18n/use-translate'

/** What fills the gaps in a sentence: the refusal's `data`, or the item of `setup` itself. */
export type ProblemDetail = Record<string, unknown>

export const detailText = (detail: ProblemDetail, key: string): string => {
  const value = detail[key]
  return typeof value === 'string' || typeof value === 'number' ? String(value) : ''
}

/** Problems of the project's repository, its working copies and the recycle area. */
export function checkoutProblemText(
  t: Translate,
  code: string,
  detail: ProblemDetail
): string | null {
  const path = detailText(detail, 'path')
  const n = detailText(detail, 'n')
  const why = detailText(detail, 'why')
  switch (code) {
    case 'not_a_git_repository':
      return t(
        'components.murcottTasks.refusal.notGit',
        'This project is not a Git repository, and tasks need Git. Run git init and make a first commit in its folder, or choose another project.'
      )
    case 'project_folder_missing':
      return t(
        'components.murcottTasks.refusal.projectFolderMissing',
        'This project’s folder is not there: {{path}}',
        { path }
      )
    case 'base_missing':
      return t(
        'components.murcottTasks.refusal.baseMissing',
        'New work starts from {{base}}, and the repository has no such commit. Make a first commit, then refresh.',
        { base: detailText(detail, 'base') }
      )
    case 'meta_tracked':
      return t(
        'components.murcottTasks.refusal.metaTracked',
        '{{path}} is part of a commit, so no working copy can be made. Take it out of the repository first.',
        { path }
      )
    case 'meta_unusable':
      return t(
        'components.murcottTasks.refusal.metaUnusable',
        '{{path}} does not lead to a folder, so rulings are kept in {{to}} instead.',
        { path, to: detailText(detail, 'to') }
      )
    case 'rulings_unwritten':
      return t(
        'components.murcottTasks.refusal.rulingsUnwritten',
        '{{n}} rulings hold but could not be copied to {{path}}.',
        { n, path }
      )
    case 'settings_unreadable':
      return t(
        'components.murcottTasks.refusal.settingsUnreadable',
        'The host can’t read its task settings: {{path}}',
        { path }
      )
    case 'worktree_limit':
      return t(
        'components.murcottTasks.refusal.worktreeLimit',
        'All {{max}} working copies are in use. Release one that is no longer needed.',
        { max: detailText(detail, 'max') }
      )
    case 'checkout_failed':
      if (!why) {
        return t(
          'components.murcottTasks.refusal.checkoutUnavailable',
          'Could not prepare the working copy. Check its branch and uncommitted changes before retrying.'
        )
      }
      return t(
        'components.murcottTasks.refusal.checkoutFailed',
        'The working copy could not be made: {{why}}',
        { why }
      )
    case 'commit_missing':
      return t(
        'components.murcottTasks.refusal.commitMissing',
        'The repository does not have this commit.'
      )
    case 'parent_missing':
    case 'parent_not_directory':
    case 'parent_not_owned':
    case 'parent_not_private':
      return t(
        'components.murcottTasks.refusal.parent',
        'The folder for working copies can’t be used: {{path}}. It must be a folder that is yours and closed to other users.',
        { path }
      )
    case 'tree_dirty':
      return t(
        'components.murcottTasks.refusal.treeDirty',
        'The working copy has changes that are in no commit, or is not on its own branch: {{path}}',
        { path }
      )
    case 'tree_marked':
      return t(
        'components.murcottTasks.refusal.treeMarked',
        'Git was told not to report changes of {{n}} files in {{path}}, so it is not known what would be lost.',
        { n, path }
      )
    case 'ignored_files':
      return t(
        'components.murcottTasks.refusal.ignoredFiles',
        '{{n}} files that Git ignores are in no commit. Nothing was moved.',
        { n }
      )
    case 'no_verdict':
      return t(
        'components.murcottTasks.refusal.noVerdict',
        'Pass or return this round first. Then its working copy can be released.'
      )
    case 'not_releasable':
    case 'already_released':
      return t(
        'components.murcottTasks.refusal.nothingToRelease',
        'This round has no working copy to release.'
      )
    case 'release_failed':
      return t(
        'components.murcottTasks.refusal.releaseFailed',
        'The working copy was not moved and is still at {{path}}: {{why}}',
        { path, why }
      )
    case 'recycle_elsewhere':
      return t(
        'components.murcottTasks.refusal.recycleElsewhere',
        'Working copies in {{path}} can’t be released: the recycle area is on another disk.',
        { path }
      )
    default:
      return null
  }
}
