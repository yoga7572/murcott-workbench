// What a person picks for a bot (New bot: model, effort, fast mode, permissions), as arguments the CLI
// is started with. Nothing here is typed into a running CLI: its own commands for these change the
// person's defaults for every other session.
import { RpcError } from '../rpc/host.mjs'

const refuse = sentence => { throw new RpcError('invalid_argument', sentence) }
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max']
// Ask is spelled out: without it the CLI would follow the person's own default mode.
const MODES = { ask: 'default', 'accept-edits': 'acceptEdits', auto: 'auto', 'full-access': 'bypassPermissions' }

// The same modes as the CLI's hooks name them. One the page has no name for is shown as the CLI says it.
export const pickOf = mode => Object.entries(MODES).find(([, cli]) => cli === mode)?.[0] ?? mode
// By the names the composer's menu has for them; null: the person's own settings.
const NAMES = { ask: 'Ask for approval', 'accept-edits': 'Accept edits', auto: 'Approve for me', 'full-access': 'Full access' }
export const modeName = mode => mode ? NAMES[mode] ?? mode : '你自己的設定'
export const isPermissionPick = mode => Object.hasOwn(MODES, mode)

// { args, settings }: arguments, and members to add to the settings file the CLI is given anyway.
// What was not picked is left out, so the CLI follows the person's own settings. A pick that cannot be
// honoured is refused; it is never dropped in silence.
export function launchOptions(agent, { launch, permissionMode } = {}) {
  const { model, options = {} } = launch ?? {}, args = [], settings = {}
  if (agent !== 'claude') {
    if (model || permissionMode || Object.keys(options).length)
      refuse(`Murcott cannot set a model or options for the ${agent} CLI yet. Leave them on their defaults.`)
    return { args, settings }
  }
  if (model !== undefined) {
    if (!/^[\p{L}\p{N}][^\s\p{Cc}]*$/u.test(model)) refuse('Claude Code cannot be started with that model name. Pick another model.')
    args.push('--model', model)
  }
  for (const [name, value] of Object.entries(options)) {
    if (name === 'effort' && EFFORTS.includes(value)) args.push('--effort', value)
    else if (name === 'fastMode' && ['true', 'false'].includes(value)) settings.fastMode = value === 'true'
    else refuse(`Claude Code cannot be started with ${name} set to ${value}. Leave it on its default.`)
  }
  if (permissionMode !== undefined) {
    if (!Object.hasOwn(MODES, permissionMode)) refuse('Claude Code has no such permission mode. Pick another one.')
    args.push('--permission-mode', MODES[permissionMode])
  }
  return { args, settings }
}
