import {
  boundEditPatch,
  countEditPatchLines,
  type NativeChatEditPatch,
  type NativeChatEditPatchHunk
} from '../../../shared/native-chat/tools/native-chat-edit-patch'
import { extractString } from '../../../shared/text/trimmed-string'
import { asRecord } from '../../ai-vault/parsing/session-record-fields'

const MAX_EDIT_PATCH_HUNKS = 40
const MAX_EDIT_PATCH_HUNK_LINES = 400

/** Every resolved hunk of a result; call-side snippet pairs cannot supply real file line numbers. */
export function claudeWholeEditPatch(record: Record<string, unknown>): NativeChatEditPatch | null {
  const result = asRecord(record.toolUseResult)
  const raw = result?.structuredPatch
  if (!Array.isArray(raw) || raw.length === 0) {
    return null
  }
  const hunks: NativeChatEditPatchHunk[] = []
  for (const entry of raw) {
    const hunk = asRecord(entry)
    const lines = hunk?.lines
    if (
      typeof hunk?.oldStart !== 'number' ||
      typeof hunk.newStart !== 'number' ||
      !Array.isArray(lines)
    ) {
      continue
    }
    hunks.push({
      oldStart: hunk.oldStart,
      oldLines: typeof hunk.oldLines === 'number' ? hunk.oldLines : 0,
      newStart: hunk.newStart,
      newLines: typeof hunk.newLines === 'number' ? hunk.newLines : 0,
      lines: lines.flatMap((line) => (typeof line === 'string' ? [line] : []))
    })
  }
  if (hunks.length === 0) {
    return null
  }
  const filePath = extractString(result?.filePath)
  return { ...(filePath ? { filePath } : {}), hunks }
}

/** The hunks a chat draws: a part of a large edit, with the counts of the whole. */
export function claudeEditPatch(record: Record<string, unknown>): NativeChatEditPatch | null {
  const whole = claudeWholeEditPatch(record)
  if (!whole) {
    return null
  }
  const shown = whole.hunks
    .slice(0, MAX_EDIT_PATCH_HUNKS)
    .map((hunk) => boundEditPatch({ hunks: [hunk] }, MAX_EDIT_PATCH_HUNK_LINES, undefined, 0))
  return whole.hunks.length > shown.length || shown.some((part) => part.truncated)
    ? {
        ...whole,
        hunks: shown.flatMap((part) => part.hunks),
        truncated: true,
        ...countEditPatchLines(whole.hunks)
      }
    : whole
}
