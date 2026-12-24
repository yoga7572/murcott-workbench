import { unwrapRuntimeRpcResult } from '../../rpc/calls/runtime-rpc-result'
import { parseRemoteRuntimePtyId } from '../../../../../shared/remote-runtime/remote-runtime-pty-id'
import { translate } from '@/i18n/i18n'
import { reportHostActionFailure } from './host-action-failure'
import { isWebRuntimeSessionActive } from '../../web-session-tabs-sync/identity/web-runtime-session-environment'

// Clear host buffer or snapshot replay undoes local terminal.clear().
export function clearWebRuntimeTerminalBuffer(ptyId: string | null | undefined): boolean {
  return callWebRuntimeTerminalAction(ptyId, 'terminal.clearBuffer', () =>
    translate(
      'runtime.hostAction.clearFailed',
      'The terminal was cleared only in this window; its text will come back.'
    )
  )
}

// Reset host modes or its next snapshot rearms them.
export function resetWebRuntimeTerminalInputModes(ptyId: string | null | undefined): boolean {
  return callWebRuntimeTerminalAction(ptyId, 'terminal.resetInputModes', () =>
    translate('runtime.hostAction.resetFailed', 'The terminal was reset only in this window.')
  )
}

function callWebRuntimeTerminalAction(
  ptyId: string | null | undefined,
  method: 'terminal.clearBuffer' | 'terminal.resetInputModes',
  failure: () => string
): boolean {
  if (!ptyId) {
    return false
  }
  const remote = parseRemoteRuntimePtyId(ptyId)
  const environmentId = remote?.environmentId?.trim()
  if (!remote || !environmentId || !isWebRuntimeSessionActive(environmentId)) {
    return false
  }
  void window.api.runtimeEnvironments
    .call({
      selector: environmentId,
      method,
      params: { terminal: remote.handle },
      timeoutMs: 15_000
    })
    .then((response) => {
      unwrapRuntimeRpcResult(response)
    })
    .catch((error) => {
      reportHostActionFailure(failure(), error)
    })
  return true
}
