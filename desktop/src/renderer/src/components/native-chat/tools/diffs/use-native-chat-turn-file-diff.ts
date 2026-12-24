import { useEffect, useState } from 'react'
import { createNativeChatFileHref } from '../../../../../../shared/native-chat/file-access/native-chat-href-routing'
import type { NativeChatFileGitChange } from '../../links/actions/native-chat-file-git-diff'
import { useNativeChatFileOpen } from '../../links/actions/native-chat-link-click-context'

/** Why a row shows the turn's own edits; `changed` when git has a diff of the file to open instead. */
export type NativeChatTurnFileSource = NativeChatFileGitChange['kind'] | 'unknown'

/** Clicking a changed file opens git's diff where there is one, and else unfolds the turn's own edits. */
export function useNativeChatTurnFileDiff(
  path: string,
  open: boolean,
  setOpen: (open: boolean) => void
): { source: NativeChatTurnFileSource | null; onOpen: () => void } {
  const opener = useNativeChatFileOpen()
  const href = createNativeChatFileHref(path, 'literal')
  const [source, setSource] = useState<NativeChatTurnFileSource | null>(null)
  useEffect(() => {
    if (!open || !opener) {
      return
    }
    let current = true
    opener.gitChange(href).then(
      ({ kind }) => current && setSource(kind),
      () => current && setSource('unknown')
    )
    return () => {
      current = false
    }
  }, [href, open, opener])
  const onOpen = (): void => {
    if (!opener) {
      setOpen(!open)
      return
    }
    opener.gitChange(href).then(
      (change) => {
        if (change.kind === 'changed') {
          opener.openGitDiff(change)
        } else {
          setOpen(!open)
        }
      },
      () => setOpen(!open)
    )
  }
  return { source, onOpen }
}
