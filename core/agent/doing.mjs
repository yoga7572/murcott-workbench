// The latest unfinished tool of the main agent, as its hooks reported it.
import { awaited, awaitedLine, clip } from './status.mjs'

const CLEAR = new Set(['outbox_submit', 'owner_turn', 'followup_submit', 'outbox_stop', 'owner_stop',
  'followup_stop', 'stop_failure', 'interrupt', 'session_start', 'session_end'])
const idOf = p => typeof p?.tool_use_id === 'string' && p.tool_use_id || null

function summary(p) {
  const ask = awaited({ tool: p?.tool_name, input: p?.tool_input })
  if (!ask || !ask.tool.trim()) return null
  const toolInput = awaitedLine(ask.brief)
  return { toolName: clip(ask.tool, 60), ...(toolInput ? { toolInput } : {}) }
}

// Keep only the visible summary and correlation ids, never the full tool input.
// A permission request has no tool-use id; tie it to the latest matching main tool.
export function doingAfter(was = null, e) {
  const p = e.payload
  if (CLEAR.has(e.disposition)) return null
  if (p?.agent_id) return was
  switch (e.disposition) {
    case 'tool_start': {
      const fields = summary(p)
      return fields && { ...fields, id: idOf(p) }
    }
    case 'tool_end':
    case 'tool_failed':
      return was?.id && idOf(p) && was.id !== idOf(p) ? was : null
    case 'permission': {
      if (!was || !p?._ask) return was
      const fields = summary(p)
      return fields && fields.toolName === was.toolName && fields.toolInput === was.toolInput
        ? { ...was, ask: p._ask } : was
    }
    default: return was
  }
}
