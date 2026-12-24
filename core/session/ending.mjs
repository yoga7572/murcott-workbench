// How a turn ended, told from two records only: the event the CLI's hook reported, and the line about the
// same failure in the conversation file that event names. Nothing is read off the terminal's screen.
//
// The shapes are those of Claude Code: StopFailure as its hooks reference describes it, the line as
// versions 2.1.284 to 2.1.357 wrote it. What goes in and comes out, for other callers: README.md here.

const words = v => typeof v === 'string' && v.trim() ? v.trim() : null
const seconds = v => Number.isFinite(v) && v > 0 && v < 1e11 ? v*1000 : null
const REASON = 2000

/** What is kept of an error line of the conversation file; null for any other line. */
export function errorLine(r) {
  if (r?.type !== 'assistant' || r.isApiErrorMessage !== true) return null
  const content = r.message?.content, limits = r.quotaLimits, info = r.apiErrorParams?.rate_limit_info
  const text = Array.isArray(content) ? content.filter(c => c?.type === 'text').map(c => c.text).join('\n') : content
  const resetsAt = seconds(limits?.resetsAt) ?? seconds(info?.resetsAt)
  return {error:words(r.error),apiError:words(r.apiError),text:words(text),
    ...(limits?.status === 'rejected' || info?.status === 'rejected' ? {spent:true} : {}),...(resetsAt ? {resetsAt} : {})}
}

const SPENT = new Set(['usage_limit_reached','model_requires_usage_credits'])
const SPENT_HOOK = new Set(['rate_limit','billing_error'])
// The same code is used when the service itself is overrun; the CLI then says that it is not the person's limit.
const NOT_THEIRS = /not your usage limit/i
const TIMEOUT = /\b(?:request timed out|no response from api|stream idle timeout|the response stopped arriving)\b/i
const FAILED = new Set(['server_error','authentication_failed','oauth_org_not_allowed','account_on_hold','invalid_request',
  'model_not_found','max_output_tokens','cloud_credential_error','rate_limit'])

/**
 * What a StopFailure was: { kind, reason, resetsAt? }. `kind` is 'usage' (a plan's or a key's limit), 'timeout',
 * 'error' (the service or the way to it), or 'other' where the CLI's records do not tell. `reason` is the CLI's
 * own words, or null; `resetsAt` (ms) only where the CLI gave the time itself.
 */
export function failureOf(payload,line = null) {
  const code = words(payload?.error) ?? line?.error ?? null
  const said = words(payload?.last_assistant_message) ?? line?.text ?? words(payload?.error_details)
  const reason = said ?? (code === 'unknown' ? null : code)
  const spent = SPENT.has(line?.apiError) || line?.spent === true || SPENT_HOOK.has(code)
  const kind = spent && !NOT_THEIRS.test(said ?? '') ? 'usage'
    : line?.apiError === 'stream_idle_timeout' || TIMEOUT.test(said ?? '') ? 'timeout'
    : FAILED.has(code) ? 'error' : 'other'
  return {kind,reason:reason && Array.from(reason).slice(0,REASON).join(''),...(kind === 'usage' && line?.resetsAt ? {resetsAt:line.resetsAt} : {})}
}

/**
 * How the turn an event closes has ended: 'normal', 'error', 'usage', 'timeout', 'stopped' (by the person) or
 * 'cancelled' (cut short by anything else). `event` is one of the seat driver's, { name, payload }; `line` the
 * matching errorLine, if there is one. A failure of no known kind is an 'error'. Null: no turn ends with this event.
 */
export function turnEnd(event,line = null) {
  const p = event?.payload ?? {}
  switch (event?.name) {
    case 'Stop': return 'normal'
    case 'StopFailure': { const {kind} = failureOf(p,line); return kind === 'other' ? 'error' : kind }
    // Older versions name neither who nor why: then only the person could.
    case 'Interrupt': return (p.source ?? 'user') === 'user' && (p.reason ?? 'stop') === 'stop' ? 'stopped' : 'cancelled'
    default: return null
  }
}
