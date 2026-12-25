// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { holdBrowserAttachmentFiles } from '@/lib/files/drop/browser-attachment-files'
import { formatNativeChatFileReference } from '../../../../../../shared/native-chat/input/composer/agent-image-paste'
import {
  getNativeChatStagedFilePaths,
  reconcileNativeChatStagedDraft
} from '../../drafts/native-chat-draft-attachment-staging'
import { attachNativeChatLocalAttachmentPaths } from './native-chat-local-attachment-drop'

it('keeps a file let go together with a picture, in either order', async () => {
  for (const names of [
    ['note one.txt', 'pic.png'],
    ['pic.png', 'note one.txt']
  ]) {
    const scope = `agent-session:${names[0]}`
    const paths = holdBrowserAttachmentFiles(names.map((name) => new File(['x'], name)))
    // As the composer does: a picture changes the draft at once, the references after the batch.
    const images: { id: string; path: string }[] = []
    const draft = (text: string): void =>
      reconcileNativeChatStagedDraft(scope, { text, images: [...images] } as never)
    await attachNativeChatLocalAttachmentPaths({
      reserved: paths.map((path, n) => ({ path, chipId: `chip-${n}` })),
      owner: { kind: 'local', stagingScope: scope } as never,
      draftScopeKey: scope,
      claimedPaths: new Set(),
      isAbandoned: () => false,
      ownerStillCurrent: () => true,
      setNotice: (notice) => expect(notice).toBeNull(),
      chips: {
        begin: () => null,
        drop: () => true,
        resolve: (id, path) => {
          images.push({ id, path })
          draft('')
          return true
        },
        attachReferences: (references, options) => {
          options?.insertReferences?.(references.map(({ path }) => path))
          return true
        }
      },
      attachResolvedPaths: (_paths, _connection, options) => {
        const files: string[] = []
        options?.operation?.apply((added) => void files.push(...added))
        draft(files.map(formatNativeChatFileReference).join(' '))
      }
    })
    expect(getNativeChatStagedFilePaths(scope).sort()).toEqual([...paths].sort())
  }
})
