import { basename } from '@/lib/path'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { DiscardAllArea } from '../../../../../../shared/source-control/listing/source-control-discard-all-sequence'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'

export type DiscardConfirmationCopy = {
  title: string
  description: string
  confirmLabel: string
  deleteAction: boolean
}

/** Discard deletes untracked and intent-to-add files; staged additions retain their index version. */
export function discardDeletesEntryFile(entry: Pick<GitStatusEntry, 'area' | 'status'>): boolean {
  if (entry.area === 'untracked' || entry.status === 'untracked') {
    return true
  }
  // Worktree-side A and R rows come only from intent-to-add entries, which discard deletes.
  return entry.area === 'unstaged' && (entry.status === 'added' || entry.status === 'renamed')
}

export function getDiscardEntryConfirmationCopy(
  entry: Pick<GitStatusEntry, 'area' | 'path' | 'status'>,
  t: Translate = translate
): DiscardConfirmationCopy {
  const name = basename(entry.path)

  if (discardDeletesEntryFile(entry)) {
    return {
      title: t('common.delete', 'Delete'),
      description: t(
        'sourceControl.discard.toTrash.entry',
        'This file is not in git yet. It moves to the Trash.'
      ),
      deleteAction: true,
      confirmLabel: t('sourceControl.discard.delete', 'Delete')
    }
  }

  if (entry.status === 'deleted') {
    return {
      title: t(
        'auto.components.right.sidebar.source.control.discard.confirmation.5c0bdbc4cb',
        'Restore "{{value0}}"?',
        { value0: name }
      ),
      description: t(
        'sourceControl.discard.restoreStagedVersionDescription',
        'This will restore the last staged version and discard the deletion. This cannot be undone.'
      ),
      deleteAction: false,
      confirmLabel: t('sourceControl.discard.restore', 'Restore')
    }
  }

  return {
    title: t(
      'auto.components.right.sidebar.source.control.discard.confirmation.d4df3a61df',
      'Discard changes to "{{value0}}"?',
      { value0: name }
    ),
    description: t(
      'sourceControl.discard.unstagedChangesDescription',
      'This will revert the unstaged changes to this file. This cannot be undone.'
    ),
    deleteAction: false,
    confirmLabel: t('sourceControl.discard.discard', 'Discard')
  }
}

export function getDiscardAreaConfirmationCopy(
  area: DiscardAllArea,
  t: Translate = translate
): DiscardConfirmationCopy {
  switch (area) {
    case 'untracked':
      return {
        title: t('common.delete', 'Delete'),
        description: t(
          'sourceControl.discard.toTrash.untracked',
          'These files are not in git yet. They move to the Trash.'
        ),
        deleteAction: true,
        confirmLabel: t('common.delete', 'Delete')
      }
    case 'staged':
      return {
        title: t(
          'auto.components.right.sidebar.source.control.discard.confirmation.5ddd8cac7f',
          'Discard all staged changes?'
        ),
        description: t(
          'sourceControl.discard.toTrash.staged',
          'This will revert staged changes, which cannot be undone, and move staged new files to the Trash. Files that also have unstaged changes are only unstaged and keep those changes.'
        ),
        deleteAction: false,
        confirmLabel: t('sourceControl.discard.discardAll', 'Discard all')
      }
    case 'unstaged':
      return {
        title: t(
          'auto.components.right.sidebar.source.control.discard.confirmation.2ae5a785b3',
          'Discard all unstaged changes?'
        ),
        description: t(
          'sourceControl.discard.toTrash.unstaged',
          'This will revert unstaged changes, which cannot be undone, and move any untracked files among them to the Trash.'
        ),
        deleteAction: false,
        confirmLabel: t('sourceControl.discard.discardAll', 'Discard all')
      }
  }
}
