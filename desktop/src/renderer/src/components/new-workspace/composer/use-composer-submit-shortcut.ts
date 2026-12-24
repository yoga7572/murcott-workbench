import { useEffect } from 'react'
import { addAppKeyListener, removeAppKeyListener } from '@/lib/keyboard/app-keyboard-router'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { shouldAllowComposerEnterSubmitTarget } from '@/lib/workspace/creation/new-workspace-enter-guard'

/** Creation uses the screen submit chord, outside configurable app commands. */
export function useComposerSubmitShortcut({
  composerRef,
  disabled,
  submit
}: {
  composerRef: React.RefObject<HTMLElement | null>
  /** Also while a nested dialog owns input: this capture handler must never submit the composer under it. */
  disabled: boolean
  submit: () => Promise<void>
}): void {
  useEffect(() => {
    if (disabled) {
      return
    }
    const onKeyDown = (event: KeyboardEvent): void => {
      if (
        !isScreenSubmitShortcut(event) ||
        !(event.target instanceof HTMLElement) ||
        !shouldAllowComposerEnterSubmitTarget(event.target, composerRef.current) ||
        composerRef.current?.hasAttribute('data-sparse-preset-editing')
      ) {
        return
      }
      event.preventDefault()
      void submit()
    }
    addAppKeyListener('keydown', onKeyDown)
    return () => removeAppKeyListener('keydown', onKeyDown)
  }, [composerRef, disabled, submit])
}
