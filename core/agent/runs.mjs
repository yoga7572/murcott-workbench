// Which model a CLI runs, and with how much effort, in its own words. A CLI says both in what its hooks
// report, and it is the only one who knows: the person may have changed either in the terminal.
// { model, effort }: a member left out was never reported; `effort: null` means that it was, and that
// the CLI no longer says so (a model without effort levels).

// The end of a turn and a request for permission carry the effort. Tool calls and prompts do not say it.
const SAYS_EFFORT = new Set(['Stop', 'PermissionRequest', 'Interrupt', 'StopFailure'])
// Of another conversation, or of nobody's: not what this seat runs.
const STRANGE = new Set(['unbound', 'missing_session', 'inactive_session', 'duplicate_session'])
const text = v => typeof v === 'string' && v.trim() ? v.trim() : undefined

export function runsAfter(was, e) {
  const p = e.payload
  // A helper may run another model than the one who sent it.
  if (!p || p.agent_id || STRANGE.has(e.disposition)) return was
  const model = text(p.model), effort = text(p.effort?.level), now = { ...was }
  // A CLI that begins anew begins with what it was started with. One that goes on with a conversation
  // does not say its model at first; until it does, the last one it told of stands.
  if (e.disposition === 'session_start' && p.source === 'startup') delete now.effort
  if (model) now.model = model
  if (effort) now.effort = effort
  else if (model && now.effort && SAYS_EFFORT.has(e.name)) now.effort = null
  return now
}

// `eventsAfter(after, limit)`: one seat's events in order. Told up to and including event `last`.
export function runsSince(eventsAfter, { last = 0, runs = {} } = {}, until = Infinity) {
  for (;;) {
    const events = eventsAfter(last, 256)
    for (const e of events) {
      if (e.id > until) return { last, runs }
      runs = runsAfter(runs, e); last = e.id
    }
    if (events.length < 256) return { last, runs }
  }
}

// What the page may say of it. Nothing without a model the CLI named; and the effort it was started with
// only as long as the CLI has never said one itself.
export function saidRuns(runs, launch) {
  if (!runs?.model) return null
  const effort = runs.effort === undefined ? launch?.options?.effort : runs.effort
  return { model: runs.model, ...(effort ? { effort } : {}) }
}
