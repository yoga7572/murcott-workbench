// Driver notifications are only wakeups. Facts are read from its durable
// outbox; neither a notification count nor a timestamp identifies a reply.
function* events(row) {
  if (row.origin?.kind !== 'room' || typeof row.dedupeKey !== 'string') return
  const outboxId = String(row.id), common = {outboxId, dedupeKey:row.dedupeKey}
  const prefix = 'room-seat:' + outboxId + ':'
  if (row.status === 'answered') {
    yield {...common, type:'reply', first:true, text:row.reply ?? '', eventId:prefix + 'reply:0'}
    for (const [i, f] of row.followUps.entries())
      yield {...common, type:'reply', first:false, text:f.text, eventId:prefix + 'reply:' + (i + 1)}
  } else if (['failed','unknown','cancelled'].includes(row.status)) {
    yield {...common, type:row.status, eventId:prefix + row.status,
      ...(row.status === 'cancelled' ? {} : {reason:row.reason ?? row.status})}
  }
}

export function roomReplies({sql, driver, clock, checkOpen}) {
  sql.exec(`CREATE TABLE IF NOT EXISTS room_delivery (
    eventId TEXT PRIMARY KEY, outboxId TEXT NOT NULL, deliveredAt INTEGER NOT NULL
  ) STRICT`)
  const seen = sql.prepare('SELECT 1 FROM room_delivery WHERE eventId=?')
  const acknowledge = sql.prepare('INSERT INTO room_delivery VALUES (?,?,?)')
  const historical = sql.prepare('SELECT DISTINCT seatId FROM room_submissions')
  // One durable room consumer; unsubscribe and close never acknowledge a
  // callback that lost its subscription while it was pending.
  let sub, tail = Promise.resolve(), scheduled, full = false
  const dirty = new Map(), retry = new Map()
  function mark(map, seatId, id) {
    if (!map.has(seatId)) map.set(seatId, new Set())
    map.get(seatId).add(id)
  }

  async function drain() {
    scheduled = undefined
    const target = sub, scan = full, batch = new Map()
    full = false
    if (!target) return
    for (const map of [retry, dirty]) {
      for (const [s, ids] of map) for (const id of ids) mark(batch, s, id)
      map.clear()
    }
    if (scan) {
      for (const {id} of driver.seats()) batch.set(id, null)
      for (const {seatId} of historical.all()) batch.set(seatId, null)
    }
    let failure
    for (const [seatId, ids] of batch) {
      if (sub !== target) break
      // Stable driver insertion order within each seat; one unready room
      // operation does not suppress independent members' replies.
      for (const row of driver.outbox(seatId)) {
        if (ids && !ids.has(row.id)) continue
        for (const e of events(row)) {
          if (sub !== target) return
          if (seen.get(e.eventId)) continue
          try {
            await target.listener(e)
            if (sub !== target) return
            acknowledge.run(e.eventId, e.outboxId, clock())
          } catch (err) {
            mark(retry, seatId, row.id)
            failure ??= {err}
            break
          }
        }
      }
    }
    if (failure) throw failure.err
  }
  function queue() {
    if (!scheduled) {
      scheduled = tail.then(drain)
      // Live notifications have no caller awaiting them. Explicit replay
      // gets the original promise and can report a rejection to the host.
      tail = scheduled.catch(() => {})
    }
    return scheduled
  }
  function subscribe(listener) {
    checkOpen()
    if (sub || typeof listener !== 'function') throw new Error('Expected one room listener.')
    const target = {listener}
    const off = driver.subscribe(n => {
      if (sub !== target) return
      if (n.type === 'outbox') mark(dirty, n.seatId, n.id)
      if (dirty.size || retry.size || (n.type === 'seat' && scheduled === undefined))
        queue()
    })
    sub = target
    target.off = () => {
      if (sub !== target) return
      sub = undefined; off(); dirty.clear(); retry.clear()
    }
    return target.off
  }
  function replay() { checkOpen(); full = true; return queue() }
  async function stop() { sub?.off(); await tail }
  return {subscribe, replay, stop}
}
