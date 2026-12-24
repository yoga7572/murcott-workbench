// A controlled outbox. Handing a message to the driver is not the same as sending to a terminal.
export function fakeSeats() {
  const listeners = new Set(), accepted = new Map(), attempts = [], ensured = [], cancelled = [], interrupted = [], deaf = new Set()
  const waiting = new Set()
  const result = {
    accepted, attempts, ensured, cancelled, interrupted, deaf, waiting, listeners,
    subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn) },
    ensure(input) { ensured.push(input); return waiting.has(input.botId) ? null : input.sessionId },
    enqueue(seat, body, { origin, dedupeKey }) {
      attempts.push({ seat, body, origin, dedupeKey })
      if (!accepted.has(dedupeKey)) accepted.set(dedupeKey, {
        seat, body, origin, dedupeKey, id: 'out-' + (accepted.size + 1), state: 'queued'
      })
      return { id: accepted.get(dedupeKey).id }
    },
    cancel(id) {
      const entry = [...accepted.values()].find(e => e.id === id)
      if (entry?.state !== 'queued') return
      entry.state = 'cancelled'; cancelled.push(id)
      return true
    },
    async interrupt(id) { interrupted.push(id); return !deaf.has(id) },
    async event(op, fields, override = {}) {
      const entry = accepted.get(op)
      for (const fn of listeners) await fn({ outboxId: entry?.id, dedupeKey: op, ...fields, ...override })
    }
  }
  return result
}
export function post(s, g, i, text, extra = {}) {
  return s.send({ groupId: g.id, revision: g.revision, messageId: '10000000-0000-4000-8000-' + String(i).padStart(12, '0'), text, ...extra })
}
