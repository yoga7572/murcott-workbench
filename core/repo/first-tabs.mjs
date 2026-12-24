// The terminals a new workspace starts with: the agent the person picked, or a shell, and next to it the
// setup script. What an agent is started with is read field by field here. A command line, arguments or
// variables sent by the page are never run: they are refused before anything is made.
import { launchOptions } from '../agent/options.mjs'
import { RpcError } from '../rpc/host.mjs'
import { setupRun } from './setup.mjs'

const MODES = { default: 'ask', ask: 'ask', manual: 'ask', acceptEdits: 'accept-edits', 'accept-edits': 'accept-edits', auto: 'auto',
  bypassPermissions: 'full-access', 'full-access': 'full-access',
  // "Your own settings": no mode at all, also when Settings has one for every CLI.
  own: null }
const refuse = what => { throw new RpcError('unsupported', `Murcott cannot start an agent with ${what} yet. Take it out and create the workspace again.`) }

// Arguments from Settings that say the same thing as something picked in the dialog. They come last on the
// command line, so left in they would win over the pick.
const SAYS = { permission: { '--permission-mode': 1, '--dangerously-skip-permissions': 0, '--allow-dangerously-skip-permissions': 0 },
  model: { '--model': 1 }, effort: { '--effort': 1 } }
function without(args, about) {
  const names = Object.assign({}, ...about.map(what => SAYS[what])), kept = []
  for (let i = 0; i < args.length; i++) {
    const name = args[i].split('=')[0]
    if (!Object.hasOwn(names, name)) kept.push(args[i])
    else if (!args[i].includes('=')) i += names[name]
  }
  return kept
}

/**
 * → null, or { agent, prompt, start } for the seat. `defaults(agent)`: what Settings has for a CLI, as a tab
 * opened from the tab bar gets it; what was picked in the dialog wins over it, member by member.
 */
export function agentWish(p, defaults = () => null) {
  for (const key of ['startupCommand', 'startupEnv', 'startupLaunchConfig']) if (p[key] != null && p[key] !== '') refuse('a command of its own')
  if (typeof p.startupAgentArgs === 'string' ? p.startupAgentArgs.trim() : p.startupAgentArgs) refuse('extra arguments')
  const agent = p.startupAgent
  if (agent == null) return null
  if (typeof agent !== 'string' || typeof (p.startupPrompt ?? '') !== 'string') throw new RpcError('invalid_argument', 'Invalid startupAgent')
  const { model, effort, fastMode, mode, permissionMode = mode, ...rest } = { ...p.startupLaunchPreferences, ...p.startupSessionOptions }
  const other = Object.keys(rest).filter(key => rest[key] != null && rest[key] !== '')
  if (other.length) refuse(other.join(', '))
  if (permissionMode != null && !Object.hasOwn(MODES, permissionMode)) refuse('the permission mode ' + permissionMode)
  const options = { ...(effort ? { effort } : {}), ...(fastMode != null ? { fastMode: String(fastMode) } : {}) }
  const { launch: usual, permissionMode: usually, args, ...set } = defaults(agent) ?? {}
  const picked = permissionMode != null, asked = picked ? MODES[permissionMode] : usually
  const start = { ...set,
    ...(args ? { args: without(args, [picked && 'permission', model && 'model', effort && 'effort'].filter(Boolean)) } : {}),
    launch: { ...usual, ...(model ? { model } : {}), options: { ...usual?.options, ...options } },
    ...(asked != null ? { permissionMode: asked } : {}) }
  // Says no here, while there is nothing to clean up.
  launchOptions(agent, start)
  return { agent, prompt: p.startupPrompt ?? '', start }
}

/**
 * `terminals`: { open(params, extra) }, as core/pane/tabs.mjs has it, or null. Never throws: the workspace is
 * there whatever becomes of its terminals. → the members to add to the reply, `warnings` among them.
 */
export async function openFirst(terminals, git, repo, worktree, { wish, draft, plan }) {
  const answer = {}, warnings = [plan.warning], at = 'id:' + worktree.id
  const failed = (what, error) => warnings.push(`${what} could not be started: ${error.message}`)
  if (terminals) {
    try {
      const { tab } = await terminals.open(wish ? { worktree: at, agent: wish.agent, agentPrompt: wish.prompt } : { worktree: at }, wish ? { start: wish.start } : undefined)
      if (wish) answer.startupTerminal = { spawned: true, tabId: tab.parentTabId, surface: 'visible' }
    } catch (error) {
      failed(wish ? 'The agent' : 'A terminal', error)
      if (wish) answer.startupTerminal = { spawned: false }
    }
  } else if (wish) { failed('The agent', Error('this host has no terminals.')); answer.startupTerminal = { spawned: false } }
  if (draft) warnings.push('The text for the agent was not typed in: ' + 'Murcott cannot leave a message unsent in a terminal yet.')
  const { state, ...receipt } = plan.receipt
  answer.setupReceipt = { ...receipt, state }
  if (plan.script) {
    try { await openSetup(terminals, git, repo, worktree, plan.script) }
    catch (error) { failed('Setup', error); answer.setupReceipt.state = 'spawn_failed' }
  }
  if (plan.mismatch) answer.setupTrustMismatch = plan.mismatch
  return { answer, warnings: warnings.filter(Boolean) }
}
export async function openSetup(terminals, git, repo, worktree, script) {
  if (!terminals) throw new RpcError('no_terminal_backend', 'this host has no terminals.')
  await terminals.open({ worktree: 'id:' + worktree.id, title: 'Setup', select: false }, { run: await setupRun(git, repo, worktree, script) })
}
