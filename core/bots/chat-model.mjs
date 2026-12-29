import { RpcError } from '../rpc/host.mjs'
import { leftBy } from '../seat/background.mjs'
import { invalid, withHomeModel } from './registry.mjs'

const refuse = message => { throw new RpcError('invalid_argument', message) }

// A request belongs to one live Home and one provider conversation, never to a bot's settings.
// Keep null (start with CLI defaults) distinct from an absent change.
export function homeModels({ bots, driver, modelResume, live, renewals, renew, announce }) {
  const { chats } = bots
  function home(p, write) {
    if (!p || typeof p.botId !== 'string' || !p.botId || typeof p.sessionId !== 'string' || !p.sessionId ||
        Object.keys(p).length !== (write ? 3 : 2) || write && !Object.hasOwn(p,'model') && p.cancel !== true)
      invalid('model request')
    const bot = bots.list().find(b => b.id === p.botId)
    if (bot?.hostId !== 'local' || bot.agent !== 'claude' || bot.chatSessionId !== p.sessionId)
      refuse('Choose the personal Home of a local Claude Code bot.')
    return bot
  }
  function seatOf(bot) {
    const id = chats.seatOf(bot.chatSessionId)
    return id && live(bot,id) ? driver.seat(id) : null
  }
  // Rechecked in the tab book as the last synchronous condition before ending the old CLI.
  function source(seat) {
    return seat?.sessionId && modelResume?.target(seat.id) === seat.sessionId ? seat.sessionId : null
  }
  function waits(seat) {
    if (!seat || seat.fault) return 'notReady'
    if (['permission','blocked'].includes(seat.state) || driver.asks(seat.id).length) return 'approval'
    if (driver.outbox(seat.id).some(r => r.status === 'queued')) return 'queue'
    if (seat.state !== 'idle' || seat.hookState !== 'idle' || seat.subagents.length) return 'turn'
    if (leftBy(seat).length) return 'background'
    if (!driver.ready(seat.id)) return 'notReady'
    return null
  }
  function status(bot) {
    const { active, change } = chats.models(bot.id), seat = seatOf(bot)
    // Older catalogues predate the launch snapshot. A later settings edit is not evidence.
    const values = { model: active?.model ?? null, ...(!active && {modelKnown:false}), pendingModel: change?.model ?? null }
    if (change?.state === 'failed') return { ...values, state:'failed', reason:'restartFailed' }
    if (change?.state === 'restarting' || change && renewals.has(bot.id))
      return { ...values, state:'restarting', ...(seat?.state === 'blocked' && {reason:'approval'}) }
    if (change) return { ...values, state:'waiting', reason: waits(seat) ?? 'notReady' }
    if (!seat || seat.fault || !seat.sessionId) return { ...values, state:'unavailable', reason:'notReady' }
    return source(seat) ? { ...values, state:'ready' } : { ...values, state:'unavailable', reason:'noResume' }
  }
  async function switchModel(p) {
    const bot = home(p,true), { active, change } = chats.models(bot.id)
    if (change && change.state !== 'failed' && p.model === change.model) return status(bot)
    if (renewals.has(bot.id) || change?.state === 'restarting')
      refuse('Claude Code is already restarting. Wait until it is ready.')
    if (p.cancel === true) {
      if (change?.state !== 'waiting') refuse('No pending model change to cancel.')
      chats.request(bot.id,null)
      return status(bot)
    }
    withHomeModel(bot,p.model)
    const seat = seatOf(bot), provider = source(seat)
    if (!provider || seat.fault) refuse('The current conversation cannot be resumed yet.')
    if (active?.model === p.model) {
      if (change) chats.request(bot.id,null)
      return status(bot)
    }
    chats.request(bot.id,{ state:'waiting', provider, model:p.model })
    await renew(bot)
    return status(bot)
  }
  function failed(bot, change) {
    chats.request(bot.id,{ model:change.model, provider:change.provider, state:'failed' })
  }
  // The new tab is not a receipt. Only the hook from the same provider session can confirm it.
  modelResume?.afterRound(() => {
    for (const {botId,seatId} of chats.changing()) {
      if (renewals.has(botId)) continue
      const bot = bots.list().find(b => b.id === botId)
      if (!bot) continue
      const seat = seatOf(bot), {change} = chats.models(botId)
      if (!seat || seat.fault || seat.sessionId && seat.sessionId !== change.provider) {
        failed(bot,change)
      } else if (change.state === 'waiting') {
        if (!waits(seat)) void renew(bot).catch(e => console.error('murcott bots: '+e.message))
      } else if (seat.sessionId) {
        if (source(seat) !== change.provider) { failed(bot,change); continue }
        const {model,provider} = change
        if (change.restoring) failed(bot,change)
        else chats.confirmed(botId,seatId,{ model,provider })
        if (!change.restoring || 'mode' in change)
          announce({ sessionId:bot.chatSessionId,seatId,...(!change.restoring ? {model} : {}),...('mode' in change ? {mode:change.mode} : {}) })
        // A separate permission request may have arrived after the replacement was started.
        if (chats.renewing().some(row => row.botId === botId))
          void renew(bot).catch(e => console.error('murcott bots: '+e.message))
      }
    }
  })
  function restarting(botId) {
    const change = chats.models(botId).change
    return change?.state === 'restarting' || change?.state === 'waiting' && renewals.has(botId)
  }
  return { switchModel, modelStatus:p => status(home(p,false)), failed, source, waits, restarting }
}
