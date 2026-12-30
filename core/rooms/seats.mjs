import { DatabaseSync } from 'node:sqlite'
import { roomReplies } from './seats-replies.mjs'

const failure = (code, message) => Object.assign(new Error(message), { code })
const present = s => s.state !== 'ended' && s.hookState !== 'ended' && s.fault !== 'terminal_gone'

// One host owns this DB and driver. Sessions, not bot names, identify tabs.
export function createRoomSeats({ db, driver, roster, placeOf, openSeat, clock }) {
  const sql = new DatabaseSync(db)
  sql.exec(`CREATE TABLE IF NOT EXISTS room_seats (
    groupId TEXT NOT NULL, sessionId TEXT NOT NULL, seatId TEXT NOT NULL UNIQUE,
    PRIMARY KEY (groupId, sessionId)
  ) STRICT;
  CREATE TABLE IF NOT EXISTS room_submissions (
    dedupeKey TEXT PRIMARY KEY, seatId TEXT NOT NULL, outboxId TEXT UNIQUE
  ) STRICT`)
  const lookup = sql.prepare('SELECT seatId FROM room_seats WHERE groupId=? AND sessionId=?')
  const bind = sql.prepare(`INSERT INTO room_seats VALUES (?,?,?)
    ON CONFLICT(groupId,sessionId) DO UPDATE SET seatId=excluded.seatId`)
  // Which seat a member's session has, and back. A session id that would name two seats names none.
  const only = rows => rows.length === 1 ? rows[0] : null
  const bySession = sql.prepare('SELECT seatId FROM room_seats WHERE sessionId=? LIMIT 2')
  const bySeat = sql.prepare('SELECT sessionId FROM room_seats WHERE seatId=?')
  const seatOf = sessionId => only(bySession.all(sessionId))?.seatId ?? null
  function anyLive(sessionIds) {
    const ids = new Set(sessionIds.map(seatOf).filter(Boolean))
    return driver.seats().some(s => ids.has(s.id) && present(s))
  }
  const sessionOf = seatId => bySeat.get(seatId)?.sessionId ?? null
  const opening = new Map()
  let closing
  function checkOpen() { if (closing) throw new Error('Room seats are closed.') }

  async function resolve({ groupId, sessionId, botId, project }) {
    const workspace = await placeOf(groupId)
    if (typeof workspace !== 'string' || !workspace.trim())
      throw failure('room_workspace_missing', 'This member has no room workspace available.')
    const saved = lookup.get(groupId, sessionId)
    if (saved && driver.seats().some(s => s.id === saved.seatId && present(s))) return saved.seatId

    const bot = (await roster.list()).find(b => b.id === botId)
    if (!bot) throw failure('groupBotGone', 'The room member is no longer on the roster.')
    let id
    try { id = await openSeat({ workspace, agent: bot.agent, title: bot.name, botId, after: saved?.seatId ?? null,
      ...(project && { project }) }) }
    catch (e) {
      if (!e?.code) throw e
      const why = e.code === 'agent_not_installed' ? 'CLI is not installed' :
        e.code === 'agent_not_supported' ? 'CLI is not supported' : 'CLI could not be opened'
      throw failure(e.code, bot.agent + ' ' + why + (e.message ? ': ' + e.message : '.'))
    }
    if (typeof id !== 'string' || !id.trim())
      throw failure('invalid_room_seat', bot.agent + ' CLI did not return a seat ID.')
    bind.run(groupId, sessionId, id)
    return id
  }
  function ensure(input) {
    checkOpen()
    const key = JSON.stringify([input.groupId, input.sessionId])
    if (!opening.has(key)) opening.set(key, Promise.resolve().then(() => resolve(input))
      .finally(() => opening.delete(key)))
    return opening.get(key)
  }
  // Driver dedupe is per seat. Pin the room operation BEFORE calling it so
  // a crash followed by a reopened tab cannot send the same operation twice.
  const pin = sql.prepare('INSERT INTO room_submissions(dedupeKey,seatId) VALUES (?,?) ON CONFLICT DO NOTHING')
  const route = sql.prepare('SELECT * FROM room_submissions WHERE dedupeKey=?')
  const move = sql.prepare('UPDATE room_submissions SET seatId=? WHERE dedupeKey=? AND outboxId IS NULL')
  const accept = sql.prepare('UPDATE room_submissions SET outboxId=? WHERE dedupeKey=?')
  const ours = sql.prepare('SELECT 1 FROM room_submissions WHERE outboxId=?')
  function enqueue(seat, body, { origin, dedupeKey }) {
    checkOpen()
    if (origin?.kind !== 'room' || typeof dedupeKey !== 'string' || !dedupeKey.trim())
      throw new Error('Expected a named room operation.')
    pin.run(dedupeKey, seat)
    const old = route.get(dedupeKey)
    // A pin alone isn't proof of acceptance. If recovery selected another
    // seat, check the old outbox before moving an uncommitted reservation.
    if (old.seatId !== seat) {
      if (old.outboxId || driver.outbox(old.seatId).some(row => row.dedupeKey === dedupeKey)) seat = old.seatId
      else move.run(seat, dedupeKey)
    }
    const row = driver.enqueue(seat, body, { origin, dedupeKey })
    if (!Number.isSafeInteger(row.id) || row.id < 1) throw new Error('Invalid driver receipt.')
    const id = String(row.id)
    if (old.outboxId && old.outboxId !== id) throw new Error('Driver receipt changed.')
    accept.run(id, dedupeKey)
    return { id }
  }
  function cancel(id) {
    checkOpen()
    // The driver's conditional UPDATE is the authority on whether it left the queue.
    return typeof id === 'string' && Boolean(ours.get(id)) && driver.cancel(Number(id))
  }
  // A turn already typed into its CLI: refuse what it asks, or press its stop key. True once it is over.
  async function interrupt(id) {
    checkOpen()
    const seat = typeof id === 'string' && ours.get(id) && sql.prepare('SELECT seatId FROM room_submissions WHERE outboxId=?').get(id)?.seatId
    const row = seat && driver.outbox(seat).find(r => String(r.id) === id)
    if (!row) return false
    if (!['sending','sent'].includes(row.status)) return row.status !== 'queued'
    return ['stopped','exited','nothing'].includes((await driver.stop(seat)).outcome)
  }
  const replies = roomReplies({sql, driver, clock, checkOpen})
  function close() {
    closing ??= Promise.allSettled([...opening.values(), replies.stop()]).then(() => sql.close())
    return closing
  }
  return { ensure, enqueue, cancel, interrupt, subscribe:replies.subscribe, replay:replies.replay, close, seatOf, sessionOf, anyLive }
}

// This is the production room -> native terminal adapter, not a second CLI path.
export function roomSeatOpener(book, list) {
  return async ({ workspace, agent, title, botId, after, project }) => {
    const bot = list().find(b => b.id === botId)
    if (!bot || bot.agent !== agent || bot.hostId !== 'local')
      throw failure('groupBotUnavailable','The selected local member is no longer available.')
    const { launch, permissionMode } = bot
    const shared = project && agent === 'claude' ? { args:['--add-dir',project.root] } : {}
    const extra = agent === 'codex' ? { ...(project && { cwd:project.root }), start:{
      after, launch, permissionMode, codexRoom:true } } : { start:{ after, launch, permissionMode,...shared } }
    return (await book.createTerminal({worktree:workspace,agent,title,select:false},
      {...extra,guard:project?.guard})).tab.parentTabId
  }
}
