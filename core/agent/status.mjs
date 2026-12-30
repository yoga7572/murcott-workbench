import { leftBy } from '../seat/background.mjs'
import { SUBJECT, isFileTool, leading, nameOf, plain, subjectOf } from './plain.mjs'

// What a seat's row says, in the words the page has for a tab's agent
// (desktop/src/shared/agent-status/contracts/agent-status-types.ts).
const WORDS = { busy: 'working', permission: 'waiting', blocked: 'blocked', idle: 'done', stuck: 'done' }
// The page's own limits for these fields.
const PROMPT = 200, TOOL_INPUT = 160, SUMMARY = 200, MESSAGE = 8000, BEHIND = 4

export function clip(text, limit, mark = '') {
  if (text.length <= limit) return text
  const cut = text.slice(0, limit)
  return (/[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut) + mark
}
const line = text => text.replace(/\s+/g, ' ').trim()
const question = tool => ['askuserquestion', 'requestuserinput'].includes(tool.replaceAll(/[^a-z0-9]/gi, '').toLowerCase())

// What waits for the person: { tool, asks, value, text, brief }. `asks`: it is a question, and `text` is the first
// one; else `text` is what is to be allowed. `input` is JSON text and may have been cut short by the seat;
// then `value` is null and `text` as much as can be read of it. `brief` is for a row with little room: of a
// file to be changed it is the name, since a path would be cut off before it gets there.
export function awaited({ tool, input } = {}) {
  if (typeof tool !== 'string' || !tool) return null
  let value
  try { value = typeof input === 'string' ? JSON.parse(input) : input } catch { /* cut short */ }
  if (value === null || typeof value !== 'object') value = null
  const asks = question(tool), raw = value || typeof input !== 'string' ? '' : input
  const text = asks ? value ? value.questions?.[0]?.question : leading(raw, ['question'])
    : value ? value[subjectOf(value)] ?? plain(value) : leading(raw, SUBJECT) || leading(raw, ['\\w+'])
  const all = typeof text === 'string' ? text : ''
  return { tool, asks, value, text: all, brief: isFileTool(tool) ? nameOf(all) : all }
}
export const awaitedLine = text => clip(line(clip(text, SUMMARY, '…')), TOOL_INPUT)
function dialog(permission) {
  const ask = awaited(permission)
  if (!ask) return {}
  const { tool, asks, value, text, brief } = ask, toolInput = awaitedLine(brief)
  const shown = { toolName: tool, ...(toolInput ? { toolInput } : {}) }
  // A question has its own card. One that cannot be read gets none: "allow" would answer it.
  if (asks) return value ? { ...shown, interactivePrompt: JSON.stringify(value) } : shown
  return { ...shown, interactivePrompt: JSON.stringify({ approval: { tool, summary: clip(text, SUMMARY, '…') } }) }
}

// The page's words for a turn that failed. A usage limit is told apart from the other ways by `usageLimit`.
// `held`: it stands until the host takes it back, however long that is.
const failedTurn = ({ kind, resetsAt }, seat) => ({ state: 'done', outcome: 'failure', stateStartedAt: seat.stateSince ?? seat.updatedAt,
  failure: { error: kind === 'usage' ? 'rate_limit' : kind, held: true, ...(kind === 'usage' ? { usageLimit: resetsAt ? { resetsAt } : {} } : {}) } })

// Null while there is nothing to say: starting, unknown, ended. Fields a seat does not have yet are left out.
// `runs`: the model and the effort the CLI runs with, as runs.mjs says them. `stop`: how its last turn
// failed, as stops.mjs says it. `stopped`: the person stopped that turn. `again`: its CLI is being started
// again to send what waits, which is work although the seat has nothing to tell yet.
// `doing`: the latest unfinished main tool, as doing.mjs remembers it.
export function seatStatus(seat, runs = null, stop = null, stopped = false, again = false, doing = null) {
  // A seat that stopped taking sent work (`stuck`) is still a program the person can type into; the
  // tab says what that program is doing, by the hooks, and not that the queue is held.
  const word = seat?.state === 'stuck' && Object.hasOwn(WORDS, seat.hookState ?? '') ? seat.hookState : seat?.state
  const state = again ? 'working' : Object.hasOwn(WORDS, word ?? '') ? WORDS[word] : stop?.held ? 'done' : null
  if (!state) return null
  // Ready, and nothing was ever asked of it: the page must not count that as a finished turn.
  // Nor one that the person stopped, or that failed and that they have seen to: nothing was finished by that.
  const untouched = state === 'done' && (stop ? !stop.held : stopped || !seat.prompt && !seat.lastMessage && !seat.promptId)
  const children = (seat.subagents ?? []).map(({ id, agentType, startedAt }) =>
    ({ id, ...(agentType ? { agentType } : {}), state: 'working', startedAt }))
  // Its turn is over and something it started goes on, which ends with the CLI. The page has a word for that:
  // still at work, watching, with the agent itself done.
  const behind = state === 'done' && word === 'idle' && seat.fault !== 'terminal_gone' ? leftBy(seat).map(b => clip(line(b.description ?? b.type), PROMPT)) : []
  return {
    state: behind.length ? 'working' : state,
    ...(behind.length ? { workingMode: 'monitoring', backgroundCommands: behind.slice(0, BEHIND) } : {}),
    prompt: clip(line(seat.prompt ?? ''), PROMPT),
    updatedAt: seat.updatedAt,
    stateStartedAt: seat.stateSince ?? seat.updatedAt,
    stateHistory: [],
    agentType: seat.native ? 'codex' : 'claude',
    ...(untouched && !behind.length ? { sessionBoundary: true } : {}),
    ...(runs?.model ? { model: runs.model } : {}),
    // While it works the page takes this for the answer being written, and the last one is not that.
    // Nor is it the answer to a turn that failed or was stopped.
    ...(state === 'done' && !stop && !stopped && seat.lastMessage ? { lastAssistantMessage: clip(seat.lastMessage, MESSAGE) } : {}),
    ...(state === 'waiting' && seat.permission ? dialog(seat.permission) : {}),
    ...(state === 'working' && word === 'busy' && seat.fault !== 'terminal_gone' && doing ? {
      toolName: doing.toolName, ...(doing.toolInput ? { toolInput: doing.toolInput } : {})
    } : {}),
    ...(state === 'done' && stop?.held ? { mainAgent: failedTurn(stop, seat) }
      : behind.length && !stop ? { mainAgent: { state: 'done', outcome: stopped ? 'cancellation' : 'success', stateStartedAt: seat.stateSince ?? seat.updatedAt } } : {}),
    ...(children.length ? { subagents: children } : {}),
    ...(seat.sessionId ? { providerSession: { key: 'session_id', id: seat.sessionId,
      ...(seat.transcriptPath ? { transcriptPath: seat.transcriptPath } : {}),
      ...(seat.cwd ? { cwd: seat.cwd } : {}),
      ...(runs?.effort ? { effort: runs.effort } : {}) } } : {})
  }
}

// `pane` says where on the page the seat sits: { tabId, leafId, terminal, worktreeId }.
export function agentStatus(seat, { tabId, leafId, terminal, worktreeId }, runs = null, stop = null, stopped = false, again = false, doing = null) {
  const status = seatStatus(seat, runs, stop, stopped, again, doing)
  return status && { ...status, paneKey: tabId + ':' + leafId, terminalHandle: terminal, worktreeId, tabId }
}

// Two rows with the same face look the same on the page, so only one of them is worth sending.
export function face(seat, runs = null, stop = null, stopped = false, again = false, doing = null) {
  const status = seatStatus(seat, runs, stop, stopped, again, doing)
  return status && JSON.stringify({ ...status, updatedAt: 0, stateStartedAt: seat.stateSince ?? 0 })
}
