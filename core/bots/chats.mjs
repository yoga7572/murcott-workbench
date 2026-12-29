import { RpcError } from '../rpc/host.mjs'
import { isPermissionPick } from '../agent/options.mjs'
import { leftBy } from '../seat/background.mjs'
import { invalid, withHomeModel } from './registry.mjs'
import { homeModels } from './chat-model.mjs'

const present = s => s.state !== 'ended' && s.hookState !== 'ended' && s.fault !== 'terminal_gone'
// The page shows a host's own words only under this code, and only when they are a plain sentence.
const refuse = (sentence, data) => { throw new RpcError('invalid_argument', sentence, data) }

// A bot's one-to-one chat is a session with a fixed id, spoken through one seat: a tab in the bot's
// own folder running its CLI. `book` is the tab book and `driver` the seat driver; both are null on a
// host without a terminal backend, where no chat can be opened. `rescan` looks again for the CLIs that
// are installed: the host remembers what it found when it started, and the person may have added one.
// A renewal carries only the changes actually made: a permission, a model, or both.
export function createBotChats({ bots, book, driver, modelResume, rescan = async () => {}, renewed = () => {} }) {
  const opening = new Map()
  const workspace = bot => 'folder:' + bot.folderWorkspaceId

  // Both are asked: a tab just closed is gone from the book before its seat has been seen to end.
  const standing = (worktree, seatId) => !!seatId && driver.seats().some(s => s.id === seatId && present(s)) &&
    book.list({ worktree }).tabs.some(t => t.type === 'terminal' && t.parentTabId === seatId && t.launchAgent)

  // The new terminal takes the place of the one whose CLI is gone, whoever asked for it: the page that
  // opens the chat, the button, or the next message. `kept`: the old tab stays beside it.
  async function openOne(botId, renewSeat) {
    const bot = bots.list().find(b => b.id === botId)
    if (!bot) throw new RpcError('bot_not_found', 'No such bot.')
    if (!book || !driver) refuse('This host has no terminal backend, so a bot cannot be started.')
    // Without this the terminal would start in the person's home folder instead.
    if (!bots.homes.pathOf(bot.folderWorkspaceId)) refuse('The folder of this bot is missing or was replaced.')
    const worktree = workspace(bot), { sessionId, seatId } = bots.chats.of(botId)
    const chat = { sessionId, title: bot.name, agent: bot.agent, pinned: true }
    if (renewSeat && renewSeat !== seatId) return { sessionId }
    if (!renewSeat && standing(worktree, seatId)) {
      book.showChat({ worktree, ...chat })
      return { sessionId }
    }
    const { active, change } = bots.chats.models(botId)
    const switching = renewSeat && change?.state === 'waiting'
    const sameModel = renewSeat && active?.provider && active.provider === models.source(driver.seat(seatId))
    const launch = switching ? withHomeModel(bot,change.model) : sameModel ? withHomeModel(bot,active.model) : bot.launch
    const mode = bots.chats.renewing().some(r => r.botId === botId) ? { mode:bot.permissionMode ?? null } : {}
    return book.replacingTab(worktree, seatId, async replacement => {
      if (renewSeat && (!replacement || !await replacement.endIdleAgent(() => {
        if (!standing(worktree,renewSeat) || !quiet(renewSeat)) return false
        if (switching) {
          const seat = driver.seat(seatId)
          if (models.waits(seat)) return false
          if (models.source(seat) !== change.provider) refuse('The original conversation can no longer be resumed.')
        }
        return true
      }))) return { sessionId }
      let why = null
      const missing = e => {
        if (!['agent_not_installed', 'agent_lookup_failed'].includes(e?.code)) throw e
        why = e.code === 'agent_lookup_failed' ? e.message : null
      }
      // The CLI goes on with what was said through the seat before, and with what was picked for this bot.
      const begin = { after: seatId, launch, permissionMode: bot.permissionMode,
        ...(switching ? { requireResume:change.provider } : {}) }
      const looks = await replacement?.looks(), styled = looks && { ...looks, plain: bot.name }
      const start = () => book.createTerminal({ worktree, agent: bot.agent, title: bot.name, select: false,
        ...(replacement ? { afterTabId: replacement.afterTabId } : {}) }, { chat, start: begin, styled })
      let made, restoring = false
      try {
        made = switching ? await start() : await start().catch(missing) ?? await rescan().then(start).catch(missing)
      } catch (e) {
        // The old terminal has already ended. One attempt to restore its known launch on the
        // very same conversation. Never loosen the resume check or send input to recover it.
        if (!switching || !active) throw e
        begin.launch = { ...bot.launch, model:active.model ?? undefined }
        restoring = true
        made = await start()
      }
      if (!made) refuse(why ?? `The ${bot.agent} CLI is not installed. Install it and sign in, then open this bot again.`,
        why ? undefined : { cliMissing: bot.agent })
      const { tab } = made
      // What the person said and the old CLI never got stays theirs: the session layer takes it along.
      if (seatId) driver.setAside(seatId)
      try {
        const selected = sameModel ? active : { model:launch?.model ?? null }
        bots.chats.bind(botId,tab.parentTabId,switching ? active : selected,
          switching ? { ...change, state:'restarting', ...mode, ...(restoring ? {restoring} : {}) } : null)
      }
      catch (e) {
        // The bot was deleted while its CLI was starting: nothing would ever lead back to these tabs.
        book.hideChat({ worktree, sessionId })
        await book.closeTab({ worktree, tabId: tab.parentTabId })
        throw e
      }
      const kept = await replacement?.finish(tab.parentTabId, styled).catch(e => console.error('murcott bots: ' + String(e?.message ?? e)))
      if (renewSeat && !switching && 'mode' in mode) announce({sessionId,seatId:tab.parentTabId,...mode})
      return { sessionId, ...(kept ? { kept: true } : {}) }
    })
  }

  // The page asks from several places at once, and again whenever the tab is not there.
  function open(p) {
    const botId = p?.botId
    if (typeof botId !== 'string' || !botId.trim()) invalid('botId')
    return once(botId)
  }
  function once(botId, renewSeat) {
    if (!opening.has(botId)) opening.set(botId, openOne(botId, renewSeat).finally(() => opening.delete(botId)))
    return opening.get(botId)
  }

  // A CLI takes another permission mode only when it is started; typing its own command would change the
  // person's default for every other session. So it is ended and started again, going on with the same
  // conversation, and only while it does nothing and nothing waits for it. What it left running in the
  // background would end with it, so that is waited for as well.
  const readyExceptBackground = s => s?.state === 'idle' && !s.fault && !s.subagents.length &&
    !driver.outbox(s.id).some(r => ['queued', 'sending', 'sent'].includes(r.status))
  const quiet = seatId => {
    const s = driver.seats().find(s => s.id === seatId)
    return readyExceptBackground(s) && !leftBy(s).length
  }
  const renewals = new Map()
  function announce(event) {
    try { renewed(event) }
    catch (e) { console.error('murcott bots: ' + String(e?.message ?? e)) }
  }
  const models = homeModels({bots,driver,modelResume,renewals,renew,announce,
    live:(bot,id) => !!driver && !!book && standing(workspace(bot),id)})
  function renew(bot) {
    const { seatId } = bots.chats.of(bot.id), worktree = workspace(bot)
    if (renewals.has(bot.id) || !standing(worktree, seatId) || !quiet(seatId)) return renewals.get(bot.id) ?? null
    const change = modelResume && bots.chats.models(bot.id).change
    const switching = change?.state === 'waiting'
    if (change?.state === 'restarting' || switching && models.waits(driver.seat(seatId))) return null
    const done = (async () => {
      // A CLI at rest is worth more than none: it is ended only once another one can be started.
      const found = await rescan()
      if (found && !found.includes(bot.agent)) refuse(`The ${bot.agent} CLI could not be started again just now, so its permissions were not changed. Try again.`)
      await opening.get(bot.id)
      if (switching && await driver.holdsCli(seatId) === false) refuse('The original CLI is no longer available.')
      if (!standing(worktree, seatId) || !quiet(seatId)) return
      await once(bot.id, seatId)
      // Another job in the tab can veto replacement. Do not rescan and relaunch every tick.
      if (switching && bots.chats.seatOf(bot.chatSessionId) === seatId && !models.waits(driver.seat(seatId)))
        models.failed(bot,change)
    })().catch(e => {
      if (!switching) throw e
      if (bots.chats.seatOf(bot.chatSessionId) === seatId) models.failed(bot,change)
    }).finally(() => renewals.delete(bot.id))
    renewals.set(bot.id, done)
    return done
  }
  // Nobody is there to be told about a failure, so it is tried a few times, and at the next turn's end.
  async function again(bot, tries = 3) {
    if (renewals.has(bot.id)) return
    try { await renew(bot) } catch (e) {
      if (tries > 1) return again(bot, tries - 1)
      console.error('murcott bots: ' + String(e?.message ?? e))
    }
  }
  // One picked in the middle of a turn waits for its end, also over a restart of the host.
  driver?.subscribe(({ type, seatId }) => {
    if (type !== 'seat' || !bots.chats.renewing().some(r => r.seatId === seatId)) return
    queueMicrotask(() => {
      const row = bots.chats.renewing().find(r => r.seatId === seatId), bot = row && bots.list().find(b => b.id === row.botId)
      if (bot) again(bot)
    })
  })

  const chats = {
    open,
    modelStatus:models.modelStatus,
    switchModel:models.switchModel,
    // The desktop may show a Home before the owner speaks. Allocate the
    // stable conversation, never a seat or a shell, even after a restart.
    view({ botId } = {}) {
      if (typeof botId !== 'string' || !botId.trim()) invalid('botId')
      const bot = bots.list().find(b => b.id === botId)
      if (!bot) throw new RpcError('bot_not_found', 'No such bot.')
      if (!book || !driver) refuse('This host has no terminal backend.')
      if (!bots.homes.pathOf(bot.folderWorkspaceId)) refuse('The folder of this bot is missing or was replaced.')
      const { sessionId, seatId } = bots.chats.of(botId)
      if (!bot.chatSessionId && !seatId) bots.chats.bind(botId, null)
      book.showChat({ worktree: workspace(bot), sessionId, title: bot.name, agent: bot.agent, pinned: true })
      return { sessionId }
    },
    // For the session layer: the permission mode picked for this chat, and how to change it. `own`: the
    // person's own settings. Resolves once a CLI at rest runs in it, or at once where one is at work.
    permissionOf(sessionId) {
      const bot = bots.list().find(b => b.chatSessionId === sessionId)
      // `waits`: picked, but its CLI still runs in the mode before, until it is started again.
      if (!bot) return null
      const pending = bots.chats.renewing().find(r => r.botId === bot.id)
      const s = pending && driver?.seats().find(s => s.id === pending.seatId)
      return { mode: bot.permissionMode ?? null, waits: Boolean(pending),
        // Its turn is over, and what it left running is all that is waited for.
        behind: Boolean(s && readyExceptBackground(s) && leftBy(s).length), async change(mode) {
        if (mode !== 'own' && !isPermissionPick(mode)) refuse('Claude Code has no such permission mode. Pick another one.')
        if (bot.agent !== 'claude') refuse(`Murcott cannot change the permissions of the ${bot.agent} CLI yet.`)
        if (renewals.has(bot.id)) {
          await renewals.get(bot.id)
          return chats.permissionOf(sessionId)?.change(mode)
        }
        const before = bot.permissionMode ?? null, waited = bots.chats.renewing().some(r => r.botId === bot.id)
        bots.chats.permission(bot.id, mode === 'own' ? null : mode)
        try { await renew(bot) } catch (e) {
          // Still the old CLI: what is shown must be what it runs in.
          if (standing(workspace(bot), bots.chats.seatOf(sessionId))) bots.chats.permission(bot.id, before, waited)
          throw e
        }
      } }
    },
    // For the session layer: is the CLI of this chat there, and how to start it again. Null when the
    // session is no bot's own chat.
    chatOf(sessionId) {
      const bot = book && driver && bots.list().find(b => b.chatSessionId === sessionId)
      return bot ? { unstarted: bots.chats.seatOf(sessionId) === null,
        modelRestart: models.restarting(bot.id),
        live: () => standing(workspace(bot), bots.chats.seatOf(sessionId)),
        // The page says only that it did not start; why is for the host's log.
        async reopen() {
          try { return { kept: !!(await chats.open({ botId: bot.id })).kept } }
          catch (e) { console.error('murcott bots: ' + String(e?.message ?? e)); throw e }
        } } : null
    },
    update(p) {
      const bot = bots.update(p)
      if (Object.hasOwn(p.updates, 'name')) book?.renamed({ worktree: workspace(bot) })
      return bot
    },
    // Its chat goes with the bot. Its terminal is not ended here: the page closes a workspace's tabs itself.
    delete(p) {
      const bot = bots.list().find(b => b.id === p?.botId), done = bots.delete(p)
      if (bot?.chatSessionId) book?.hideChat({ worktree: workspace(bot), sessionId: bot.chatSessionId })
      return done
    },
    folderRenamed: id => { book?.renamed({ worktree: 'folder:' + id }) },
    seatOf: bots.chats.seatOf,
    sessionOf: bots.chats.sessionOf
  }
  return chats
}
