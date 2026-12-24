import { useCallback, useLayoutEffect, useRef } from 'react'
import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import type { ComposerProjectSettingsHandle } from './ComposerProjectSettings'

/** A workspace is made with the project settings as they stand in the dialog: what is still being edited is saved first. */
export function useSaveThenCreate(
  create: () => Promise<void>,
  isCancelled: () => boolean
): {
  projectSettingsRef: React.RefObject<ComposerProjectSettingsHandle | null>
  saveThenCreate: () => Promise<void>
} {
  const projectSettingsRef = useRef<ComposerProjectSettingsHandle | null>(null)
  const latestCreate = useRef(create)
  useLayoutEffect(() => {
    latestCreate.current = create
  })
  const saving = useRef(false)
  const saveThenCreate = useCallback(async (): Promise<void> => {
    if (saving.current) {
      return
    }
    const save = projectSettingsRef.current?.save()
    if (save) {
      saving.current = true
      const saved = await save.finally(() => {
        saving.current = false
      })
      if (!saved) {
        toast.error(translate('sessionHistory.settings.saveError', 'Could not save. Try again.'))
        return
      }
      // A new setup script may ask whether to run it; the next render knows.
      await new Promise((resolve) => setTimeout(resolve, 0))
      if (isCancelled()) {
        return
      }
    }
    await latestCreate.current()
  }, [isCancelled])
  return { projectSettingsRef, saveThenCreate }
}
