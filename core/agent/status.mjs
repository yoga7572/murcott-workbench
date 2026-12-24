// What a seat's row says, in the words the page has for a tab's agent
// (desktop/src/shared/agent-status/contracts/agent-status-types.ts).
const WORDS = { busy: 'working', permission: 'waiting', blocked: 'blocked', idle: 'done', stuck: 'done' }
// The page's own limits for these fields.
const PROMPT = 200, TOOL_INPUT = 160, SUMMARY = 200, MESSAGE = 8000

function clip(text, limit, mark = '') {
  if (text.length <= limit) return text
  const cut = text.slice(0, limit)
  return (/[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut) + mark
}
const line = text => text.replace(/\s+/g, ' ').trim()
const question = tool => ['askuserquestion', 'requestuserinput'].includes(tool.replaceAll(/[^a-z0-9]/gi, '').toLowerCase())

// `input` is JSON text and may have been cut short by the seat.
function dialog({ tool, input }) {
  if (typeof tool !== 'string' || !tool) return {}
  let value
  try { value = typeof input === 'string' ? JSON.parse(input) : input } catch { /* cut short */ }
  const whole = value !== null && typeof value === 'object'
  const raw = typeof input === 'string' ? input : JSON.stringify(input) ?? ''
  const direct = whole ? value.command ?? value.file_path ?? value.path ?? value.url ?? value.pattern : undefined
  const summary = clip(typeof direct === 'string' && direct ? direct : raw, SUMMARY, '…')
  const shown = { toolName: tool, ...(summary ? { toolInput: clip(line(summary), TOOL_INPUT) } : {}) }
  // A question has its own card. One that cannot be read gets none: "allow" would answer it.
  if (question(tool)) return whole ? { ...shown, interactivePrompt: JSON.stringify(value) } : shown
  return { ...shown, interactivePrompt: JSON.stringify({ approval: { tool, summary } }) }
}

// Null while there is nothing to say: starting, unknown, ended. Fields a seat does not have yet are left out.
export function seatStatus(seat) {
  // A seat that stopped taking sent work (`stuck`) is still a program the person can type into; the
  // tab says what that program is doing, by the hooks, and not that the queue is held.
  const word = seat?.state === 'stuck' && Object.hasOwn(WORDS, seat.hookState ?? '') ? seat.hookState : seat?.state
  const state = Object.hasOwn(WORDS, word ?? '') ? WORDS[word] : null
  if (!state) return null
  // Ready, and nothing was ever asked of it: the page must not count that as a finished turn.
  const untouched = state === 'done' && !seat.prompt && !seat.lastMessage && !seat.promptId
  const children = (seat.subagents ?? []).map(({ id, agentType, startedAt }) =>
    ({ id, ...(agentType ? { agentType } : {}), state: 'working', startedAt }))
  return {
    state,
    prompt: clip(line(seat.prompt ?? ''), PROMPT),
    updatedAt: seat.updatedAt,
    stateStartedAt: seat.stateSince ?? seat.updatedAt,
    stateHistory: [],
    agentType: 'claude',
    ...(untouched ? { sessionBoundary: true } : {}),
    ...(seat.model ? { model: seat.model } : {}),
    // While it works the page takes this for the answer being written, and the last one is not that.
    ...(state === 'done' && seat.lastMessage ? { lastAssistantMessage: clip(seat.lastMessage, MESSAGE) } : {}),
    ...(state === 'waiting' && seat.permission ? dialog(seat.permission) : {}),
    ...(children.length ? { subagents: children } : {}),
    ...(seat.sessionId ? { providerSession: { key: 'session_id', id: seat.sessionId,
      ...(seat.transcriptPath ? { transcriptPath: seat.transcriptPath } : {}),
      ...(seat.cwd ? { cwd: seat.cwd } : {}) } } : {})
  }
}

// `pane` says where on the page the seat sits: { tabId, leafId, terminal, worktreeId }.
export function agentStatus(seat, { tabId, leafId, terminal, worktreeId }) {
  const status = seatStatus(seat)
  return status && { ...status, paneKey: tabId + ':' + leafId, terminalHandle: terminal, worktreeId, tabId }
}

// Two rows with the same face look the same on the page, so only one of them is worth sending.
export function face(seat) {
  const status = seatStatus(seat)
  return status && JSON.stringify({ ...status, updatedAt: 0, stateStartedAt: seat.stateSince ?? 0 })
}
