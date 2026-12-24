import type { ConfirmationDialogContextValue } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
import {
  getFileExplorerOperationRoute,
  getFileExplorerOwnerUnresolvedMessage
} from '../navigation/file-explorer-operation-owner'
import type { TreeNode } from '../tree/file-explorer-types'

export function needsRemoteDeleteConfirmation(node: TreeNode): boolean {
  const owner = node.operationOwner ?? { kind: 'unresolved' as const }
  return owner.kind !== 'local' && getFileExplorerOperationRoute(owner) !== null
}

export function isLocalDeleteNode(node: TreeNode): boolean {
  return (node.operationOwner ?? { kind: 'unresolved' as const }).kind === 'local'
}

export function getFileDeleteErrorMessage(error: unknown): string | undefined {
  const message = readIpcErrorDetail(error)
  return message === getFileExplorerOwnerUnresolvedMessage()
    ? translate(
        'auto.components.right.sidebar.useFileDeletion.8b8ee9d22f',
        "Couldn't determine which host owns this file. Check the workspace connection and try again."
      )
    : message
}

// The host behind this window puts what it deletes into the Trash of its computer.
export function confirmRemoteDelete(
  confirm: ConfirmationDialogContextValue,
  node: TreeNode
): Promise<boolean> {
  return confirm({
    title: translate('common.delete', 'Delete'),
    description: [
      node.name,
      node.isDirectory
        ? translate(
            'fileExplorer.toTrash.folder',
            'The folder and everything in it move to the Trash.'
          )
        : translate('fileExplorer.toTrash.file', 'The file moves to the Trash.')
    ].join('\n'),
    confirmLabel: translate('auto.components.right.sidebar.useFileDeletion.92276aceb7', 'Delete'),
    confirmVariant: 'destructive'
  })
}

export function fileDeleteFailedMessage(
  name: string,
  isRemote: boolean,
  isWindows: boolean
): string {
  if (isRemote) {
    return translate(
      'auto.components.right.sidebar.useFileDeletion.deleteFailed',
      "Failed to delete '{{name}}'.",
      { name }
    )
  }
  return isWindows
    ? translate(
        'auto.components.right.sidebar.useFileDeletion.recycleBinFailed',
        "Failed to move '{{name}}' to the Recycle Bin.",
        { name }
      )
    : translate(
        'auto.components.right.sidebar.useFileDeletion.trashFailed',
        "Failed to move '{{name}}' to the Trash.",
        { name }
      )
}

export function mixedBatchDeleteDescription(isWindows: boolean): string {
  return isWindows
    ? translate(
        'auto.components.right.sidebar.useFileDeletion.mixedRecycleBin',
        'Remote items are permanently deleted and cannot be undone. Local items move to the Recycle Bin.'
      )
    : translate(
        'auto.components.right.sidebar.useFileDeletion.mixedTrash',
        'Remote items are permanently deleted and cannot be undone. Local items move to the Trash.'
      )
}
