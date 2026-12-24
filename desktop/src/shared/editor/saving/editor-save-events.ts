export const MURCOTT_EDITOR_SAVE_DIRTY_FILES_EVENT = 'murcott:editor-save-dirty-files'
export const MURCOTT_EDITOR_PREPARE_HOT_EXIT_EVENT = 'murcott:editor-prepare-hot-exit'

export type EditorSaveDirtyFilesDetail = {
  claim: () => void
  resolve: () => void
  reject: (message: string) => void
}

export type EditorPrepareHotExitDetail = EditorSaveDirtyFilesDetail
