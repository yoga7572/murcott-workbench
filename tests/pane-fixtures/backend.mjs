// A deterministic attach seam, including synchronous initial repaint.
export function backend() {
  const handles = new Map(), attached = [], killed = []
  let id = 0
  return {
    handles, attached, killed,
    async create({ cwd, labels }) {
      const handle = 'back-' + ++id
      handles.set(handle, { handle, cwd, labels, alive: true })
      return { handle }
    },
    async list() { return [...handles.values()] },
    async inspect(h) { return { alive: handles.has(h), foreground: null, idle: true } },
    async kill(h) {
      killed.push(h); handles.delete(h)
      for (const io of attached) if (io.handle === h) io.finish({ reason: 'ended', exitCode: 0 })
    },
    async attach(handle, options) {
      if (!handles.has(handle)) throw new Error('no_connected_pty')
      let onData, onClose
      const io = { handle, options, writes: [], auto: [], credits: [], sizes: [], detaches: 0,
        onData(fn) { onData = fn; if (io.greeting) fn(Buffer.from(io.greeting)) },
        onClose(fn) { onClose = fn }, data(b) { onData?.(b) }, finish(e) { onClose?.(e) },
        write(b) { io.writes.push(Buffer.from(b)) }, writeAutomatic(b) { io.auto.push(Buffer.from(b)) },
        resize(c, r) { io.sizes.push([c,r]) }, consumed(n) { io.credits.push(n) },
        detach() { io.detaches++; io.finish({ reason: 'detached' }) },
        greeting: this.greeting }
      attached.push(io)
      return io
    }
  }
}
