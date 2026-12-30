// Claude Code records a prompt typed while busy as an attachment. The input
// channel identifies a turn in the transcript, never a grant of permission.
const internal = r => r.isMeta || r.isSynthetic || r.isCompactSummary || r.isVisibleInTranscriptOnly ||
  r.isSidechain || r.agentId || (r.origin?.kind != null && r.origin.kind !== 'human') ||
  (r.rowSource === 'harness' && r.origin?.kind !== 'human')

export function claudeInput(row, limit = Infinity) {
  if (!row || internal(row)) return null
  let content, uuid = row.uuid
  if (row.type === 'attachment') {
    const a = row.attachment
    if (a?.type !== 'queued_command' || a.origin?.kind !== 'human' || internal(a) ||
        (a.commandMode != null && a.commandMode !== 'prompt')) return null
    content = a.prompt
    if (typeof a.source_uuid === 'string' && a.source_uuid) uuid = a.source_uuid
  } else if (row.type === 'user') content = row.message?.content
  else return null

  let text
  if (typeof content === 'string') text = content.slice(0, limit)
  else if (Array.isArray(content) && !content.some(p => p?.type === 'tool_result')) {
    text = content.filter(p => p?.type === 'text' && typeof p.text === 'string')
      .map(p => p.text.slice(0, limit)).join('\n')
  } else return null
  text = text.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')
  if (!text.trim() || /^\s*\[Request interrupted by user/.test(text)) return null
  return { uuid, text }
}
