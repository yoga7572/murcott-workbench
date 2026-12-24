// What a chat on this host can do, asked before any chat exists. Only what is really here is claimed; the
// recorded answers claim going back, forking, compacting and more, which no code of this host does.
import { RpcError } from '../rpc/host.mjs'

const CAN = { rewind: false, compact: false, threadGoal: false, contextUsage: false, imagePrompts: true, steering: 'queue', approvalEnforcement: 'provider' }
const obj = p => p === null || p === undefined ? {} : p

/** `agents`: the service of core/agent, or null on a host without a terminal backend. `pictures`: whether files can be kept. */
export function registerAbilities(host,{ agents = null, pictures = false } = {}) {
  host.method('agentSession.agents',async () => ({
    agents: agents ? (await agents.installed()).map(agent => ({ agent, capabilities: { ...CAN, imagePrompts: pictures } })) : []
  }))
  // A chat without a terminal is what the page asks for here. A CLI of a project runs in a terminal tab,
  // and that tab can be read as a chat.
  host.method('agentSession.createSupport',p => {
    if (typeof obj(p).agent !== 'string' || typeof obj(p).worktree !== 'string') throw new RpcError('invalid_argument','Invalid session parameters')
    return { supported: false, reason: 'On this host a CLI runs in a terminal tab. Open the tab and switch it to chat.' }
  })
  for (const [name,what] of [['subscribeAvailability','whether other CLIs are healthy'],['subscribeTurnCompletions','the end of single turns']])
    host.stream('agentSession.' + name,() => { throw new RpcError('method_not_found',`This host does not report ${what}.`) })
}
