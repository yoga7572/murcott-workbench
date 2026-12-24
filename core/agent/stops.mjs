// Whether a CLI's last turn failed, told from what its hooks reported: the same reading the chat makes of
// them (core/session/journal.mjs), for a tab whether or not a chat goes with it.
import { failureOf } from '../session/ending.mjs'

const BEGINS = new Set(['outbox_submit', 'owner_turn'])
const ENDS = new Set(['outbox_stop', 'owner_stop', 'followup_stop', 'interrupt', 'session_start', 'session_end'])

// { pid, on, failed, stopped }: the turn under way, how the last one failed, and whether the person stopped
// it; the next turn takes both back. `on` is not there while this seat has not seen a turn begin.
export function stopAfter(was = {}, e) {
  if (BEGINS.has(e.disposition)) return { pid: e.promptId, on: true, failed: null, stopped: false }
  // One that is about another turn than the one under way changes nothing.
  if (e.disposition === 'stop_failure') return !e.promptId || e.promptId === was.pid
    ? { pid: null, on: false, failed: failureOf(e.payload), stopped: false } : was
  if (!ENDS.has(e.disposition)) return was
  const session = e.disposition.startsWith('session_')
  if (!session && e.promptId && e.promptId !== was.pid) return was
  const stopped = e.disposition === 'interrupt' && was.on ? true : was.stopped ?? false
  return { ...was, pid: null, ...(was.on ? { on: false } : {}), stopped }
}

/**
 * What the tab says of it: null, or { kind, resetsAt?, held }. `held` while the seat stands still for it;
 * not once the person let it go on, and not once the limit has reset. A CLI the person left is over for a
 * tab; `offered`: a chat still has its button for this failure, and then it stands there too.
 * `carried`: the turn failed at an earlier seat, so this one has no fault; the chat's button decides alone.
 * `failed`: { kind, resetsAt? }.
 */
export function stopOf(seat, failed, now, offered = false, carried = false) {
  if (!failed) return null
  const { kind, resetsAt } = failed, over = kind === 'usage' && resetsAt <= now
  const left = seat.state === 'ended' || seat.hookState === 'ended'
  const still = left || carried ? offered : ['stop_failure', 'terminal_gone'].includes(seat.fault)
  return { kind, ...(resetsAt ? { resetsAt } : {}), held: still && !over }
}
