// The host authenticates the connection. No API to start a terminal, bind a
// handle, answer a permission prompt (that is agentSession.respondToApproval) or turn an event into terminal input.
export function registerSeatRpc(host, driver) {
  const seat = p => {
    if (typeof p?.seatId !== 'string' || !p.seatId.trim()) throw Error('seatId required')
    return p.seatId
  }
  host.method('seat.list', async () => driver.seats())
  host.method('seat.outbox', async p => driver.outbox(seat(p)))
  host.method('seat.enqueue', async p => driver.enqueue(seat(p), p.body, { origin:p.origin, dedupeKey:p.dedupeKey }))
  host.method('seat.cancel', async p => {
    if (!Number.isSafeInteger(p?.id) || p.id < 1) throw Error('valid outbox id required')
    return driver.cancel(p.id)
  })
  host.method('seat.resume', async p => driver.resume(seat(p)))
  host.stream('seat.events', (_params, _ctx, emit) => driver.subscribe(change => emit.result(change)))
}
