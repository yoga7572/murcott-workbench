// The helpers (subagents) a CLI started, as its hook events tell of them: one row each, revised in place.
import { helperModel, helperNote } from './transcript.mjs'

const LIMIT = 512
export function clip(text,limit = LIMIT) {
  if (text.length <= limit) return text
  const cut = text.slice(0,limit - 1)
  return (/[\ud800-\udbff]$/.test(cut) ? cut.slice(0,-1) : cut) + '…'
}
const text = v => typeof v === 'string' && v.trim() ? v : undefined
const short = input => {
  if (input === null || typeof input !== 'object') return undefined
  const plain = text(input.command) ?? text(input.file_path) ?? text(input.path) ?? text(input.pattern) ?? text(input.url)
  return clip(plain ?? JSON.stringify(input),200)
}

/** Takes one event of a seat; returns the helpers it changed. `all` is a plain object by helper id. */
export function helperEvent(all,e,path) {
  const p = e.payload, id = p.agent_id
  if (e.disposition === 'session_start' || e.disposition === 'session_end') return settleHelpers(all,e.at)
  if (typeof id !== 'string' || !id) return []
  let h = Object.hasOwn(all,id) ? all[id] : null, changed = true
  if (e.disposition === 'subagent_start') h = all[id] = { ...h, id, startedAt: e.at, state: 'working', settledAt: undefined, lastMessage: undefined, modelRead: undefined }
  else if (!h) return []
  else if (e.disposition === 'subagent_stop') Object.assign(h,{ state: 'completed', settledAt: e.at, lastMessage: text(p.last_assistant_message) ?? h.lastMessage })
  // Handing its report back is how a helper ends, not something it did.
  else if (e.disposition === 'tool_start' && text(p.tool_name) && p.tool_name !== 'SubagentHandback') h.tool = { toolName: p.tool_name, input: short(p.tool_input) }
  else changed = false
  const oldModel = h.modelRead?.model
  h.modelRead = helperModel(path,id,h.modelRead)
  if (!changed && oldModel === h.modelRead?.model) return []
  h.agentType ??= text(p.agent_type)
  if (!h.call) {
    const note = helperNote(path,id)
    if (note) { h.label = note.label ?? h.label; h.agentType ??= note.agentType; h.call = note.call }
  }
  return [h]
}
export function settleHelpers(all,at) {
  const open = Object.values(all).filter(h => h.state === 'working')
  for (const h of open) Object.assign(h,{ state: 'unverifiable', settledAt: at })
  return open
}
export function helperBlocks(h,groupId) {
  const label = clip(h.label ?? h.agentType ?? 'subagent')
  const block = { type: 'subagent', id: h.id, label, state: h.state, groupId, startedAt: h.startedAt,
    ...(h.settledAt ? { settledAt: h.settledAt } : {}), ...(h.agentType ? { agentType: clip(h.agentType) } : {}),
    ...(h.modelRead?.model ? { model: h.modelRead.model } : {}),
    ...(h.tool ? { operation: { toolName: clip(h.tool.toolName), ...(h.tool.input ? { input: h.tool.input } : {}) } } : {}),
    ...(h.lastMessage ? { lastMessage: clip(h.lastMessage) } : {}) }
  const words = h.state === 'working' ? `Kicked off subagent ${label}` : `Ran subagent ${label}${h.state === 'completed' ? '' : ` (${h.state})`}`
  return [{ type: 'text', text: words }, block]
}
