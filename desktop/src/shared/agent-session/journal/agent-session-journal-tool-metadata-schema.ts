import { BoundedPayload } from './agent-session-journal-bounded-payload-schema'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import * as z from 'zod'

/** Under agent-session-journal-schemas.ts's rules: what a tool call's block and row both carry. */
export const toolMetadataFields = () => ({
  mcpIdentity: z.object({ server: z.string(), tool: z.string() }).optional(),
  exitCode: z.number().int().optional(),
  durationMs: z.number().nonnegative().optional(),
  webSearchResults: z.array(z.object({ title: z.string(), url: z.string() })).optional(),
  outputImagePaths: z.array(z.string()).optional()
})

const EditPatch = lazyZodSchema(() =>
  z.object({
    filePath: z.string().optional(),
    hunks: z.array(
      z.object({
        oldStart: z.number(),
        oldLines: z.number(),
        newStart: z.number(),
        newLines: z.number(),
        lines: z.array(z.string())
      })
    ),
    created: z.boolean().optional(),
    truncated: z.boolean().optional(),
    added: z.number().optional(),
    removed: z.number().optional()
  })
)

/** What a tool call gave back, on its journal row. */
export const toolResultFields = () => ({
  output: BoundedPayload.optional(),
  editPatch: EditPatch.optional()
})
