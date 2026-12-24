// How Claude Code tells of a turn it could not finish. `line`: the fields of the error line in its
// conversation file. `hook`: its StopFailure event, in the shape of its hooks reference; no real one of
// these events was ever kept, so the hooks are written after the reference and not after a sample.
//
// Seen in real files (2.1.284 to 2.1.357, 2026-12-24), here with made-up times: usage, credits, idle,
// dropped, signedOut. After the reference alone: timedOut, busy.
export const RESETS = 1_798_122_600
const limits = {status:'rejected',resetsAt:RESETS,rateLimitType:'five_hour',overageStatus:'rejected',isUsingOverage:false}
const both = (text,line) => ({text,line,hook:{error:line.error,last_assistant_message:text}})

export const failures = {
  usage:both("You've hit your 5-hour limit · resets 10:30pm (UTC)",{error:'rate_limit',apiError:'usage_limit_reached',
    apiErrorStatus:429,apiErrorType:'rate_limit_error',apiErrorParams:{rate_limit_info:limits,limit_kind:'session'},quotaLimits:limits}),
  credits:both("You've reached your Fable limit. Run /usage-credits to continue or switch models with /model.",{error:'rate_limit',
    apiError:'model_requires_usage_credits',apiErrorStatus:429,quotaLimits:null,
    apiErrorParams:{rate_limit_info:{status:'rejected',resetsAt:RESETS,rateLimitType:'seven_day_overage_included'}}}),
  idle:both('API Error: The response stopped arriving. The response above may be incomplete.',
    {error:'server_error',apiError:'stream_idle_timeout',streamCutCause:'watchdog'}),
  timedOut:both('Request timed out',{error:'server_error'}),
  dropped:both('API Error: Connection dropped (ECONNRESET). Check your network and try again.',{error:'server_error',apiError:'connection_failed'}),
  busy:both('API Error: Server is temporarily limiting requests (not your usage limit)',{error:'rate_limit',apiErrorStatus:429}),
  signedOut:both('Login reached its time limit · Please run /login',{error:'authentication_failed'})
}
