// Every reason a request of the page can be refused for. The page has words for each
// in all languages; `message` is English and for logs. `detail` fills the gaps in
// those words, such as the folder and the command that repairs it.
export const REFUSALS=new Set(['bad_code','signed_out','bad_origin','bad_host','bad_type','bad_request','too_large','method',
  'not_found','id_conflict','no_rule','same_seat','same_vendor','worktree_limit','checkout_failed','busy','replaced',
  'already_received','seat_missing','open_failed','not_open','not_idle','not_sent','already_sent','send_unknown',
  'terminal_unreachable','commit_missing','stale','no_receipt','no_checks','blocked_work','signature_required',
  'invalid_dispatch','packet_too_large','disk_full','rejected',
  'parent_missing','parent_not_directory','parent_not_owned','parent_not_private','base_missing','seat_cli_missing','seat_env_blocked',
  'tree_in_use','tree_dirty','tree_marked','ignored_files','no_verdict','not_releasable','already_released','release_failed',
  'recycle_elsewhere','recycle_failed','in_progress','undecided'])
export function refusal(status,code,message,detail) {
  if(!REFUSALS.has(code)) throw Error('refusal without words: '+code)
  return Object.assign(Error(message),{status,code,...(detail ? {detail} : {})})
}
export const refuse=(ok,status,code,message,detail)=>{if(!ok) throw refusal(status,code,message,detail)}
export const quoted=p=>"'"+p.replaceAll("'","'\\''")+"'"
