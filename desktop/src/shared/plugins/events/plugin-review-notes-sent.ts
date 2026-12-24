import { z } from 'zod'
import type { DiffCommentDeliverySnapshot } from '../../file-review/diff-comment-mutation'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { ellipsizeCodeUnits } from '../../text/surrogate-safe-text-slice'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  PLUGIN_HOST_TEXT_MAX_LENGTH,
  PLUGIN_WORKSPACE_LIST_LIMIT
} from '../workers/plugin-host-api-workspace-methods'

/** A delivery snapshot, not the mutable note or the editor's selected text. */
export const reviewNotesSentPayloadSchema = lazyZodSchema(() =>
  z.object({
    workspaceId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
    notes: z
      .array(
        z
          .object({
            id: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
            filePath: z
              .string()
              .min(1)
              .max(32 * 1024),
            startLine: z.number().int().positive().nullable(),
            lineNumber: z.number().int().nonnegative(),
            body: z.string().max(PLUGIN_HOST_TEXT_MAX_LENGTH),
            source: z.enum(['diff', 'markdown'])
          })
          .refine((note) => note.startLine === null || note.startLine <= note.lineNumber)
      )
      .min(1)
      .max(PLUGIN_WORKSPACE_LIST_LIMIT)
  })
)

export type PluginReviewNotesSentPayload = z.output<typeof reviewNotesSentPayloadSchema>

export function projectReviewNotesSent(
  workspaceId: string,
  snapshots: readonly DiffCommentDeliverySnapshot[]
): PluginReviewNotesSentPayload | null {
  // Do not silently omit a note. The entire batch must fit the public contract.
  if (snapshots.length > PLUGIN_WORKSPACE_LIST_LIMIT) {
    return null
  }
  const projected = reviewNotesSentPayloadSchema.safeParse({
    workspaceId,
    notes: snapshots.map((note) => ({
      id: note.id,
      filePath: note.filePath,
      startLine: note.startLine ?? null,
      lineNumber: note.lineNumber,
      body:
        note.body.length > PLUGIN_HOST_TEXT_MAX_LENGTH
          ? ellipsizeCodeUnits(note.body, PLUGIN_HOST_TEXT_MAX_LENGTH - 1)
          : note.body,
      source: note.source ?? 'diff'
    }))
  })
  return projected.success ? projected.data : null
}
