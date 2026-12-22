// Every deadline of the host's own runs on this, and can be handed in: a test decides
// itself when time is over, so a busy machine cannot decide it. Returns the way to cancel.
export const after=(ms,over)=>{const t=setTimeout(over,ms);return ()=>clearTimeout(t)}
