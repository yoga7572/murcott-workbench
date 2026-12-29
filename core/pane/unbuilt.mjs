// What the page can ask of a terminal or a tab and Murcott does not do. Left unregistered, such a request
// would be answered with nothing, which the page takes for "done"; so each is refused, in words the page
// can show. Building one means registering it in rpc.mjs and taking its line out of here.
import { RpcError } from '../rpc/host.mjs'

const REFUSED = {
  'session.readTerminalScrollback': 'read back the text of a closed terminal',
  'session.tabs.openFile': 'open a file in a tab from here',
  'terminal.adoptOrphans': 'give a terminal without a tab its tab back',
  'terminal.create': 'open a terminal this way',
  'terminal.createAgentSession': 'start an agent this way',
  'terminal.ensureAgentSession': 'start an agent this way',
  'terminal.inferCodexQuestionSkip': 'skip a question of an agent',
  'terminal.openInputSession': 'type into a terminal from another device',
  'terminal.read': 'read the text of a terminal',
  'terminal.readKittyFile': 'show an image file in a terminal',
  'terminal.resizeForClient': 'fit a terminal to another device',
  'terminal.restoreFit': 'fit a terminal to this window again',
  'terminal.setAutoRestoreFit': 'fit a terminal to this window by itself',
  'terminal.setDisplayMode': 'show a terminal on another device',
  'terminal.viewClaudeAgent': 'switch the view of an agent',
  'terminal.wait': 'wait for a terminal'
}
// The page has a way of its own for a host that does not know these, and takes it on this answer only.
const ASK_ANOTHER_WAY = ['session.tabs.terminalShellChoices', 'terminal.agentId', 'terminal.getAutoRestoreFit', 'terminal.getDisplayMode',
  'terminal.resolveActive', 'terminal.resolveIdentity', 'terminal.subscribe']

export const REFUSED_TERMINAL_METHODS = [...Object.keys(REFUSED), ...ASK_ANOTHER_WAY]
export const cannot = what => new RpcError('not_built', 'Murcott cannot do this yet: ' + what)

export function registerUnbuiltTerminal(method, ensure = null, createAgent = null) {
  for (const [name, what] of Object.entries(REFUSED)) {
    if (name === 'terminal.ensureAgentSession' && ensure) method(name, ensure)
    else if (name === 'terminal.createAgentSession' && createAgent) method(name, createAgent)
    else method(name, () => { throw cannot(what) })
  }
  for (const name of ASK_ANOTHER_WAY) method(name, () => { throw new RpcError('method_not_found', 'Unknown method') })
}

// A host without a terminal backend refuses whatever would change something, and gives the reason.
const CHANGES = ['session.tabs.close', 'session.tabs.closeLifecycle', 'session.tabs.createTerminal', 'session.tabs.move',
  'session.tabs.movePaneToNewTab', 'session.tabs.reopenClosed', 'session.tabs.setTabProps', 'session.tabs.updatePaneLayout',
  'terminal.clearBuffer', 'terminal.close', 'terminal.focus', 'terminal.rename', 'terminal.resetInputModes', 'terminal.send',
  'terminal.split', 'terminal.stopExact']
export function registerNoTerminals(method, reason) {
  registerUnbuiltTerminal(method)
  for (const name of CHANGES) method(name, () => { throw new RpcError('no_terminal_backend', reason || 'This host has no terminal backend.') })
}
