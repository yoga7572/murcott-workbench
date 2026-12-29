import type { Translate } from '@/i18n/use-translate'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { checkoutProblemText, detailText, type ProblemDetail } from './task-checkout-problem-copy'

/** The host's reason in the person's language, or null for a code this page has no words for. */
export function taskProblemText(
  t: Translate,
  code: string,
  detail: ProblemDetail = {}
): string | null {
  const seat = detailText(detail, 'seat')
  if (code === 'stale' && detail.interrupted) {
    return t(
      'components.murcottTasks.refusal.interrupted',
      'That check was interrupted. Review the latest result or start a new check.'
    )
  }
  if (code === 'stale' && detail.accepted) {
    return t(
      'components.murcottTasks.counter.returnFirst',
      'To raise a new issue, return this candidate with a reason first. The original decision stays on the timeline.'
    )
  }
  if (code === 'tree_in_use' && detail.preview) {
    return t(
      'components.murcottTasks.refusal.previewOpen',
      'Close the working copy terminal before reusing or releasing this copy.'
    )
  }
  if (code === 'tree_dirty' && detail.candidateChanged) {
    return t(
      'components.murcottTasks.refusal.candidateChanged',
      'The working copy no longer matches this candidate. Its committed changes are still available.'
    )
  }
  switch (code) {
    case 'stale':
      return t(
        'components.murcottTasks.refusal.stale',
        'Check for unresolved counterexamples, new checks or a newer verdict before deciding.'
      )
    case 'replaced':
      return t(
        'components.murcottTasks.refusal.replaced',
        'This round is over: a newer one replaced it.'
      )
    case 'no_receipt':
      return t(
        'components.murcottTasks.refusal.noReceipt',
        'The seat has not reported on this round yet.'
      )
    case 'blocked_work':
      return t(
        'components.murcottTasks.refusal.blockedWork',
        'The seat reported this round as blocked, so it can’t pass.'
      )
    case 'no_checks':
      return t(
        'components.murcottTasks.refusal.noChecks',
        'No check commands are set for this work.'
      )
    case 'busy':
      return t(
        'components.murcottTasks.refusal.busy',
        'The host is already doing this. Wait for it to finish.'
      )
    case 'in_progress':
      return t(
        'components.murcottTasks.refusal.inProgress',
        '{{seat}} is still working on round {{n}}.',
        { seat, n: detailText(detail, 'n') }
      )
    case 'undecided':
      return t(
        'components.murcottTasks.refusal.undecided',
        'Round {{n}} from {{seat}} still waits for your verdict. Pass or return it first.',
        { seat, n: detailText(detail, 'n') }
      )
    case 'same_seat':
      return t('components.murcottTasks.refusal.sameSeat', 'A seat can’t review its own candidate.')
    case 'same_vendor':
      return t(
        'components.murcottTasks.refusal.sameVendor',
        'The reviewer must come from another vendor.'
      )
    case 'not_idle':
    case 'tree_in_use':
      return t(
        'components.murcottTasks.refusal.notIdle',
        'The seat is busy or is asking you something. Try again when it is idle.'
      )
    case 'not_open':
      return t('components.murcottTasks.refusal.notOpen', 'The seat’s terminal is not open yet.')
    case 'not_sent':
      return t('components.murcottTasks.refusal.notSent', 'Nothing was sent. You can try again.')
    case 'already_sent':
      return t(
        'components.murcottTasks.refusal.alreadySent',
        'The task package was already sent to this seat.'
      )
    case 'already_received':
      return t(
        'components.murcottTasks.refusal.alreadyReceived',
        'The seat already reported on this round.'
      )
    case 'send_unknown':
      return t(
        'components.murcottTasks.refusal.sendUnknown',
        'It is not known whether the task package arrived. Check the seat’s terminal.'
      )
    case 'open_failed':
      return t('components.murcottTasks.refusal.openFailed', 'The seat’s terminal did not open.')
    case 'terminal_unreachable':
    case 'no_terminal_backend':
      return t(
        'components.murcottTasks.refusal.terminalUnreachable',
        'The host’s terminal backend does not answer, so no seat can start. Restart Murcott, then try again.'
      )
    case 'no_seat':
      return t(
        'components.murcottTasks.refusal.noSeat',
        'No coding CLI was found on this computer. Install Claude Code and sign in, then refresh.'
      )
    case 'seat_missing':
      return t(
        'components.murcottTasks.refusal.seatMissing',
        'This seat’s CLI is no longer on this computer.'
      )
    case 'seat_cli_missing':
      return t(
        'components.murcottTasks.refusal.seatCliMissing',
        '{{seat}} can’t start: there is no program at {{path}}. Install it, then refresh.',
        { seat, path: detailText(detail, 'path') }
      )
    case 'seat_env_blocked':
      return t(
        'components.murcottTasks.refusal.seatEnvBlocked',
        '{{seat}} could work but not report back: its own settings hide {{missing}} from the commands it runs.',
        { seat, missing: detailText(detail, 'missing') }
      )
    case 'seat_env_unknown':
      return t(
        'components.murcottTasks.refusal.seatEnvUnknown',
        'It is not known whether {{seat}} can report back: its CLI did not answer. You can still give it work.',
        { seat }
      )
    case 'not_found':
      return t(
        'components.murcottTasks.refusal.notFound',
        'This item is no longer there. Refresh and look again.'
      )
    case 'repo_not_found':
      return t(
        'components.murcottTasks.refusal.projectGone',
        'This project is no longer in Murcott.'
      )
    case 'no_rule':
      return t(
        'components.murcottTasks.refusal.noRule',
        'This task has no acceptance criteria yet.'
      )
    case 'packet_too_large':
    case 'too_large':
      return t('components.murcottTasks.refusal.tooLarge', 'The text is too long to send.')
    case 'disk_full':
      return t(
        'components.murcottTasks.refusal.diskFull',
        'The disk is full. Free some space, then try again.'
      )
    case 'id_conflict':
      return t(
        'components.murcottTasks.refusal.idConflict',
        'The host already used this request for something else. Send it again.'
      )
    case 'forbidden':
      return t(
        'components.murcottTasks.refusal.forbidden',
        'Only the owner of this computer can do this.'
      )
    default:
      return checkoutProblemText(t, code, detail)
  }
}

export type TaskFailure = {
  text: string
  /** The host refused, so nothing was done. Otherwise the outcome is unknown. */
  refused: boolean
}

export const readRefusal = (error: unknown): { code: string; detail: ProblemDetail } | null => {
  if (!(error instanceof RuntimeRpcCallError)) {
    return null
  }
  const { data } = error.response.error
  return {
    code: error.code,
    detail: typeof data === 'object' && data !== null ? { ...data } : {}
  }
}

export function describeTaskFailure(t: Translate, error: unknown): TaskFailure {
  const refusal = readRefusal(error)
  const text = refusal ? taskProblemText(t, refusal.code, refusal.detail) : null
  if (text !== null) {
    return { text, refused: true }
  }
  const why = error instanceof Error ? error.message : String(error)
  // The host's own words, for codes that say "no" and nothing more.
  if (
    refusal &&
    [
      'bad_request',
      'rejected',
      'invalid_dispatch',
      'signature_required',
      'tasks_unavailable',
      'closing'
    ].includes(refusal.code)
  ) {
    return {
      text: t('components.murcottTasks.refusal.rejected', 'The host refused this: {{why}}', {
        why
      }),
      refused: true
    }
  }
  return {
    text: t(
      'components.murcottTasks.refusal.unknown',
      'No clear answer came from the host ({{why}}). Retry sends the same request, which is never done twice.',
      { why }
    ),
    refused: false
  }
}

/** Why something could not be read; reading again is always safe. */
export function describeTaskReadFailure(t: Translate, error: unknown): string {
  const failure = describeTaskFailure(t, error)
  return failure.refused
    ? failure.text
    : t('components.murcottTasks.refusal.unread', 'The host did not answer: {{why}}', {
        why: error instanceof Error ? error.message : String(error)
      })
}
